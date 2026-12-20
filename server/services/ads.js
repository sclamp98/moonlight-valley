"use strict";
/* Rewarded ads — SERVER-VERIFIED. The browser can only ask for an ad session and report that it started/failed; a reward is
   granted only when the server itself verifies completion:
     * ssv_hmac provider: the provider calls POST /ads/callback/:slug with {nonce, txn, ts} and an HMAC-SHA256 signature of
       "nonce.txn.ts" made with the shared secret. We check signature (constant time), timestamp window, that the session
       exists, belongs to that provider, was started, and ran at least min_watch seconds on OUR clock.
     * test provider (QA only, behind a setting): the player's own browser may complete it, after the same minimum-watch check.
   Replay protection: a session completes exactly once (conditional UPDATE), and a provider transaction id can reward once
   (unique index). Duplicate deliveries of the same callback are answered idempotently without a second reward. */
const crypto = require("crypto");
const { HttpError, notFound, badRequest } = require("../http/errors");
const { audit } = require("../audit");
const { randomToken, safeEqual } = require("../util/crypto");

const TXN_RE = /^[A-Za-z0-9_-]{6,100}$/;

function createAds(services) {
  const { db, settings, premium, analytics, box } = services;
  const aad = (id) => "ad_provider:" + id;
  const pub = (p) => ({ id: p.id, slug: p.slug, name: p.name, kind: p.kind, enabled: p.enabled, config: p.config, hasSecret: !!p.secret_enc, createdAt: p.created_at, updatedAt: p.updated_at });

  /** Caller holds the premium lock and a tx. Marks the session completed and credits the reservation. */
  async function finishVerified(t, s, txn, c, notes) {
    const done = await t.maybeOne(
      `UPDATE ad_sessions SET state = 'completed', completed_at = now(), provider_txn = $2
        WHERE id = $1 AND state = 'started' AND started_at <= now() - make_interval(secs => min_watch_s) RETURNING id`, [s.id, txn]);
    if (!done) {
      await t.query("UPDATE ad_sessions SET state = 'rejected', failure_reason = 'too_fast' WHERE id = $1 AND state = 'started'", [s.id]);
      await t.query("UPDATE reservations SET ad_failures_consecutive = ad_failures_consecutive + 1, updated_at = now() WHERE id = $1 AND state = 'reserved'", [s.reservation_id]);
      await analytics.safe(t, "ads.failed", { userId: s.user_id, props: { reason: "too_fast" } });
      return { ok: false, reason: "too_fast" };
    }
    const r = await t.maybeOne("UPDATE reservations SET ads_verified = ads_verified + 1, ad_failures_consecutive = 0, updated_at = now() WHERE id = $1 AND state = 'reserved' RETURNING id, ads_verified", [s.reservation_id]);
    await analytics.safe(t, "ads.verified", { userId: s.user_id });
    if (!r) {                                                                  // the reservation ended while the ad ran: don't waste a genuinely watched ad
      if (c["premium.carry_partial_ads"]) await t.query(`INSERT INTO user_ad_credits (user_id, ads, expires_at) VALUES ($1, 1, now() + make_interval(secs => $2::int)) ON CONFLICT (user_id) DO UPDATE SET ads = user_ad_credits.ads + 1, expires_at = EXCLUDED.expires_at`, [s.user_id, c["premium.partial_ad_credit_ttl_s"]]);
      return { ok: true, credited: "carried" };
    }
    if (r.ads_verified >= c["premium.ads_required"]) await premium.activate(t, r.id, c, notes);
    return { ok: true, adsVerified: r.ads_verified };
  }

  return {
    pub,
    /* ---------------------------- admin ---------------------------- */
    list: async () => (await db.rows("SELECT * FROM ad_providers ORDER BY created_at")).map(pub),
    async create(v, ctx) {
      const secret = v.kind === "ssv_hmac" ? randomToken(32) : null;
      try {
        const id = crypto.randomUUID();
        const p = await db.tx(async (t) => {
          const row = await t.one("INSERT INTO ad_providers (id, slug, name, kind, enabled, config, secret_enc) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7) RETURNING *", [id, v.slug, v.name, v.kind, !!v.enabled, JSON.stringify(v.config || {}), secret ? box.seal(secret, aad(id)) : null]);
          await audit(t, { actorType: "admin", actorId: ctx.admin.id, action: "admin.ads.provider_create", targetType: "ad_provider", targetId: id, meta: { slug: v.slug, kind: v.kind } }, ctx);
          return row;
        });
        return { provider: pub(p), secret };                                   // the secret is shown exactly once
      } catch (e) { if (e && e.code === "23505") throw new HttpError(409, "conflict", "An ad provider with that slug exists."); throw e; }
    },
    async update(id, v, ctx) {
      const p = await db.maybeOne("UPDATE ad_providers SET name = COALESCE($2, name), enabled = COALESCE($3, enabled), config = COALESCE($4::jsonb, config), updated_at = now() WHERE id = $1 RETURNING *", [id, v.name || null, v.enabled ?? null, v.config ? JSON.stringify(v.config) : null]);
      if (!p) throw notFound();
      await audit(db, { actorType: "admin", actorId: ctx.admin.id, action: "admin.ads.provider_update", targetType: "ad_provider", targetId: id, meta: { enabled: v.enabled } }, ctx);
      return pub(p);
    },
    async rotateSecret(id, ctx) {
      const p = await db.maybeOne("SELECT kind FROM ad_providers WHERE id = $1", [id]); if (!p) throw notFound();
      if (p.kind !== "ssv_hmac") throw badRequest("This provider kind has no secret.");
      const secret = randomToken(32);
      await db.query("UPDATE ad_providers SET secret_enc = $2, updated_at = now() WHERE id = $1", [id, box.seal(secret, aad(id))]);
      await audit(db, { actorType: "admin", actorId: ctx.admin.id, action: "admin.ads.secret_rotate", targetType: "ad_provider", targetId: id }, ctx);
      return { secret };
    },
    async remove(id, ctx) {
      try { const r = await db.query("DELETE FROM ad_providers WHERE id = $1", [id]); if (!r.rowCount) throw notFound(); await audit(db, { actorType: "admin", actorId: ctx.admin.id, action: "admin.ads.provider_delete", targetType: "ad_provider", targetId: id }, ctx); }
      catch (e) { if (e && e.code === "23503") throw new HttpError(409, "in_use", "This provider has ad history. Disable it instead."); throw e; }
    },
    async stats() {
      const by = await db.rows("SELECT state, count(*)::int AS n FROM ad_sessions WHERE issued_at > now() - interval '7 days' GROUP BY 1");
      const recent = await db.rows(`SELECT a.id, a.state, a.issued_at, a.completed_at, a.failure_reason, p.slug AS provider, u.email FROM ad_sessions a JOIN ad_providers p ON p.id = a.provider_id JOIN users u ON u.id = a.user_id ORDER BY a.issued_at DESC LIMIT 25`);
      return { last7Days: Object.fromEntries(by.map((r) => [r.state, r.n])), recent };
    },

    /* ---------------------------- player ---------------------------- */
    async request(user, ctx) {
      const notes = [];
      const out = await premium.locked(async (t, c) => {
        await premium.advance(t, c, notes);
        const res = await t.maybeOne("SELECT id, ad_attempts FROM reservations WHERE user_id = $1 AND state = 'reserved' FOR UPDATE", [user.userId]);
        if (!res) throw new HttpError(409, "not_reserved", "You need a reserved premium slot before watching ads.");
        const live = await t.maybeOne("SELECT s.id, s.nonce, s.expires_at, s.min_watch_s, s.state, p.slug, p.kind FROM ad_sessions s JOIN ad_providers p ON p.id = s.provider_id WHERE s.reservation_id = $1 AND s.state IN ('issued','started') AND s.expires_at > now() LIMIT 1", [res.id]);
        if (live) return { adSessionId: live.id, nonce: live.nonce, provider: { slug: live.slug, kind: live.kind }, minWatchS: live.min_watch_s, expiresAt: live.expires_at, state: live.state };
        if (res.ad_attempts >= c["premium.ad_max_attempts"]) throw new HttpError(409, "ad_limit", "Too many ad attempts for this session.");
        const testOk = c["ads.test_provider_enabled"];
        const p = await t.maybeOne("SELECT * FROM ad_providers WHERE enabled AND (kind <> 'test' OR $1::boolean) ORDER BY (kind = 'test'), created_at LIMIT 1", [testOk]);
        if (!p) throw new HttpError(503, "no_ad_provider", "Ads aren't available right now.");
        const min = Number.isInteger(p.config && p.config.minWatchS) ? p.config.minWatchS : 5;
        const s = await t.one(`INSERT INTO ad_sessions (reservation_id, user_id, provider_id, nonce, expires_at, min_watch_s) VALUES ($1,$2,$3,$4, now() + make_interval(secs => $5::int), $6) RETURNING id, expires_at`,
          [res.id, user.userId, p.id, randomToken(24), c["ads.session_ttl_s"], min]);
        await t.query("UPDATE reservations SET ad_attempts = ad_attempts + 1, updated_at = now() WHERE id = $1", [res.id]);
        const nonce = (await t.one("SELECT nonce FROM ad_sessions WHERE id = $1", [s.id])).nonce;
        return { adSessionId: s.id, nonce, provider: { slug: p.slug, kind: p.kind }, minWatchS: min, expiresAt: s.expires_at, state: "issued" };
      });
      premium.publish(notes); return out;
    },
    async start(user, sessionId) {
      const r = await db.maybeOne(`UPDATE ad_sessions SET state = 'started', started_at = now() WHERE id = $1 AND user_id = $2 AND state = 'issued' AND expires_at > now() RETURNING id, started_at`, [sessionId, user.userId]);
      if (r) return { ok: true, startedAt: r.started_at };
      const cur = await db.maybeOne("SELECT state, started_at FROM ad_sessions WHERE id = $1 AND user_id = $2", [sessionId, user.userId]);
      if (!cur) throw notFound();
      if (cur.state === "started") return { ok: true, startedAt: cur.started_at };          // duplicate start is harmless
      throw new HttpError(409, "bad_state", "This ad session can't be started.");
    },
    async fail(user, sessionId, reason, ctx) {
      const notes = [];
      await premium.locked(async (t, c) => {
        const s = await t.maybeOne("UPDATE ad_sessions SET state = 'failed', failure_reason = $3 WHERE id = $1 AND user_id = $2 AND state IN ('issued','started') RETURNING reservation_id", [sessionId, user.userId, String(reason || "client_error").slice(0, 60)]);
        if (!s) return;
        await t.query("UPDATE reservations SET ad_failures_consecutive = ad_failures_consecutive + 1, updated_at = now() WHERE id = $1 AND state = 'reserved'", [s.reservation_id]);
        await analytics.safe(t, "ads.failed", { userId: user.userId, props: { reason: String(reason || "client_error").slice(0, 60) } });
        await premium.advance(t, c, notes);
      });
      premium.publish(notes); return { ok: true };
    },
    /** QA provider only: the browser itself reports completion; still subject to min-watch timing and the setting. */
    async completeTest(user, sessionId, ctx) {
      const notes = []; let out;
      await premium.locked(async (t, c) => {
        if (!c["ads.test_provider_enabled"]) throw new HttpError(403, "test_provider_disabled", "The test ad provider is turned off.");
        const s = await t.maybeOne("SELECT s.*, p.kind FROM ad_sessions s JOIN ad_providers p ON p.id = s.provider_id WHERE s.id = $1 AND s.user_id = $2 FOR UPDATE OF s", [sessionId, user.userId]);
        if (!s) throw notFound();
        if (s.kind !== "test") throw new HttpError(403, "not_test_provider", "This ad can only be completed by its provider.");
        if (s.state === "completed") { out = { ok: true, duplicate: true }; return; }
        if (s.state !== "started") throw new HttpError(409, "bad_state", "Start the ad first.");
        out = await finishVerified(t, s, "test-" + s.id, c, notes);
        await premium.advance(t, c, notes);
      });
      premium.publish(notes);
      if (!out.ok) throw new HttpError(422, "too_fast", "The ad wasn't watched for long enough.");
      return out;
    },
    /** Server-to-server completion from an ad provider. `raw` fields are validated here; nothing is trusted before the signature checks out. */
    async callback(slug, b, signature, ctx) {
      const p = await db.maybeOne("SELECT * FROM ad_providers WHERE slug = $1 AND kind = 'ssv_hmac' AND enabled", [String(slug).slice(0, 40)]);
      if (!p || !p.secret_enc) throw notFound();
      const c = await settings.all();
      const nonce = typeof b.nonce === "string" ? b.nonce : "", txn = typeof b.txn === "string" ? b.txn : "", ts = b.ts;
      const denied = async (why, status = 401) => { await audit(db, { actorType: "system", action: "ads.callback", outcome: "denied", targetType: "ad_provider", targetId: p.id, meta: { why } }, ctx); throw new HttpError(status, "invalid_callback", "Callback rejected."); };
      if (!TXN_RE.test(txn) || nonce.length < 24 || nonce.length > 80 || !Number.isInteger(ts)) return denied("malformed", 400);
      if (Math.abs(Date.now() / 1000 - ts) > c["ads.callback_skew_s"]) return denied("stale_timestamp");
      const secret = box.open(p.secret_enc, aad(p.id));
      const want = crypto.createHmac("sha256", secret).update(`${nonce}.${txn}.${ts}`).digest("hex");
      if (typeof signature !== "string" || !safeEqual(signature.toLowerCase(), want)) return denied("bad_signature");

      const notes = []; let out;
      try {
        await premium.locked(async (t, c) => {
          const s = await t.maybeOne("SELECT * FROM ad_sessions WHERE nonce = $1 AND provider_id = $2 FOR UPDATE", [nonce, p.id]);
          if (!s) throw new HttpError(404, "unknown_session", "Unknown ad session.");
          if (s.state === "completed") { if (s.provider_txn === txn) { out = { ok: true, duplicate: true }; return; } throw new HttpError(409, "replay", "This ad session was already completed."); }
          if (s.state !== "started") throw new HttpError(409, "bad_state", "This ad session is not in progress.");
          out = await finishVerified(t, s, txn, c, notes);
          await premium.advance(t, c, notes);
        });
      } catch (e) { if (e && e.code === "23505") throw new HttpError(409, "replay", "This transaction was already used."); throw e; }
      premium.publish(notes);
      if (!out.ok) throw new HttpError(422, out.reason, "The ad wasn't watched for long enough.");
      return out;
    },
  };
}
module.exports = { createAds };
