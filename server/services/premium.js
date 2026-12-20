"use strict";
/* Premium access engine: waiting queue, slot offers, reservations, entitlements.

     waiting --(slot frees up)--> offered --(user accepts)--> reserved --(N verified ads)--> active --(time up)--> ended
        join with a free slot skips 'offered'; any state can end early (leave, timeout, heartbeat lost, admin, slot lost)

   CONCURRENCY MODEL: every mutation runs in ONE transaction that first takes a global transaction-scoped advisory lock
   (pg_advisory_xact_lock). Premium capacity is a handful of slots, so serializing is simpler and safer than clever row
   locking, and it makes "two users get the last slot" impossible. The database ALSO refuses illegal states on its own
   (unique open reservation per user and per slot, state-shape CHECKs), so a bug here cannot oversell a slot.

   TIME: all deadlines are computed by the database clock (now()), never the app server's or the browser's.
   LAZY EXPIRY: advance() runs inside every mutation, is triggered (throttled) by status/heartbeat reads and by the
   maintenance job. Correctness never depends on the cron job running; cron only makes expiry/promotion prompt for people
   who stopped polling. */
const { HttpError } = require("../http/errors");
const { audit } = require("../audit");
const { randomToken, sha256 } = require("../util/crypto");

const LIVE = "('offered','reserved','active')";
const CARRY_REASONS = new Set(["abandoned", "reserve_expired", "user_left"]);

function createPremium(services) {
  const { db, settings, analytics } = services;
  let lastTick = 0;

  // Settings are read BEFORE the lock is taken and handed to fn: reading them inside could need a second pool connection while every
  // connection is busy waiting for this very lock (pool starvation).
  const locked = async (fn) => { const c = await settings.all(); return db.tx(async (t) => { await t.query("SELECT pg_advisory_xact_lock(hashtext('mv_premium'))"); return fn(t, c); }); };
  const publish = (notes) => { for (const n of notes) services.ably.publish(`mv-premium-${n.userId}`, "status", { state: n.state, reason: n.reason || null }); };

  /** End every open reservation matching `where` (parameters from $2). Returns the rows that were ended. */
  async function endWhere(t, where, params, reason, c, notes) {
    const rows = await t.rows(
      `WITH v AS (SELECT id, state AS prev FROM reservations WHERE state <> 'ended' AND (${where}) FOR UPDATE),
            u AS (UPDATE reservations r SET state = 'ended', ended_at = now(), end_reason = $1, updated_at = now() FROM v WHERE r.id = v.id
                  RETURNING r.id, r.user_id, r.ads_verified, r.slot_id, v.prev)
       SELECT * FROM u`, [reason, ...params]);
    if (!rows.length) return rows;
    const ids = rows.map((r) => r.id);
    await t.query("UPDATE entitlements SET revoked_at = now(), revoked_reason = $2 WHERE reservation_id = ANY($1::uuid[]) AND revoked_at IS NULL", [ids, reason]);
    await t.query("UPDATE ad_sessions SET state = 'expired', failure_reason = 'reservation_ended' WHERE reservation_id = ANY($1::uuid[]) AND state IN ('issued','started')", [ids]);
    for (const r of rows) {
      if (c["premium.carry_partial_ads"] && r.prev === "reserved" && r.ads_verified > 0 && CARRY_REASONS.has(reason)) {
        await t.query(`INSERT INTO user_ad_credits (user_id, ads, expires_at) VALUES ($1, $2, now() + make_interval(secs => $3::int))
                       ON CONFLICT (user_id) DO UPDATE SET ads = EXCLUDED.ads, expires_at = EXCLUDED.expires_at`, [r.user_id, r.ads_verified, c["premium.partial_ad_credit_ttl_s"]]);
      }
      await analytics.safe(t, reason === "completed" ? "premium.completed" : "premium.ended", { userId: r.user_id, props: { reason, from: r.prev } });
      if (["abandoned", "reserve_expired", "offer_expired", "ad_failures"].includes(reason)) await analytics.safe(t, "premium.abandoned", { userId: r.user_id, props: { reason, from: r.prev } });
      notes.push({ userId: r.user_id, state: "ended", reason });
    }
    return rows;
  }

  async function capacity(t, c) {
    const r = await t.one(`SELECT (SELECT count(*)::int FROM premium_slots WHERE state = 'enabled') AS slots,
                                  (SELECT count(*)::int FROM reservations WHERE state IN ${LIVE}) AS used`);
    return { slots: r.slots, used: r.used, total: Math.min(c["premium.capacity"], r.slots) };
  }

  /** Reap everything that expired and promote the queue. Call ONLY inside locked(). */
  async function advance(t, c, notes) {
    // ad sessions that were never completed count as failures
    const exp = await t.rows("UPDATE ad_sessions SET state = 'expired', failure_reason = 'timeout' WHERE state IN ('issued','started') AND expires_at < now() RETURNING reservation_id");
    for (const rid of new Set(exp.map((x) => x.reservation_id))) {
      const n = exp.filter((x) => x.reservation_id === rid).length;
      await t.query("UPDATE reservations SET ad_failures_consecutive = ad_failures_consecutive + $2, updated_at = now() WHERE id = $1 AND state = 'reserved'", [rid, n]);
    }
    await endWhere(t, `state IN ${LIVE} AND NOT EXISTS (SELECT 1 FROM premium_slots s WHERE s.id = reservations.slot_id AND s.state = 'enabled')`, [], "slot_lost", c, notes);
    await endWhere(t, `state = 'reserved' AND ads_verified < $2 AND (ad_failures_consecutive >= $3 OR (ad_attempts >= $4 AND NOT EXISTS (SELECT 1 FROM ad_sessions a WHERE a.reservation_id = reservations.id AND a.state IN ('issued','started'))))`,
      [c["premium.ads_required"], c["premium.ad_max_consecutive_failures"], c["premium.ad_max_attempts"]], "ad_failures", c, notes);
    await endWhere(t, "state = 'active' AND ends_at <= now()", [], "completed", c, notes);
    await endWhere(t, "state = 'active' AND last_heartbeat_at < now() - make_interval(secs => $2::int)", [c["premium.active_heartbeat_grace_s"]], "abandoned", c, notes);
    // an ad that is actually playing keeps the reservation alive, but never past the hard cap
    await t.query(
      `UPDATE reservations r SET reserve_expires_at = LEAST(r.reserved_at + make_interval(secs => $1::int), (SELECT max(a.expires_at) FROM ad_sessions a WHERE a.reservation_id = r.id AND a.state IN ('issued','started')))
        WHERE r.state = 'reserved' AND r.reserve_expires_at <= now() AND r.reserved_at + make_interval(secs => $1::int) > now()
          AND EXISTS (SELECT 1 FROM ad_sessions a WHERE a.reservation_id = r.id AND a.state = 'started' AND a.expires_at > now())`, [c["premium.reservation_ad_window_max_s"]]);
    await endWhere(t, "state = 'reserved' AND reserve_expires_at <= now()", [], "reserve_expired", c, notes);
    await endWhere(t, "state = 'reserved' AND last_heartbeat_at < now() - make_interval(secs => $2::int)", [c["premium.reservation_heartbeat_grace_s"]], "abandoned", c, notes);
    await endWhere(t, "state = 'offered' AND offer_expires_at <= now()", [], "offer_expired", c, notes);
    await endWhere(t, "state IN ('offered','waiting') AND last_heartbeat_at < now() - make_interval(secs => $2::int)", [c["premium.queue_heartbeat_grace_s"]], "abandoned", c, notes);

    for (let i = 0; i < 100; i++) {                                           // promote the longest-waiting live user into each free slot
      const cap = await capacity(t, c);
      if (cap.used >= cap.total) break;
      const next = await t.maybeOne("SELECT id, user_id, enqueued_at FROM reservations WHERE state = 'waiting' ORDER BY queue_seq LIMIT 1 FOR UPDATE");
      if (!next) break;
      const slot = await t.maybeOne(`SELECT s.id FROM premium_slots s WHERE s.state = 'enabled' AND NOT EXISTS (SELECT 1 FROM reservations r WHERE r.slot_id = s.id AND r.state IN ${LIVE}) ORDER BY s.created_at, s.id LIMIT 1`);
      if (!slot) break;
      await t.query(`UPDATE reservations SET state = 'offered', slot_id = $2, offered_at = now(), offer_expires_at = now() + make_interval(secs => $3::int), last_heartbeat_at = now(), updated_at = now() WHERE id = $1`, [next.id, slot.id, c["premium.offer_ack_s"]]);
      const wait = await t.one("SELECT round(extract(epoch FROM now() - $1::timestamptz))::int AS s", [next.enqueued_at]);
      await analytics.safe(t, "premium.promoted", { userId: next.user_id, props: { wait_s: wait.s } });
      notes.push({ userId: next.user_id, state: "offered" });
    }
  }

  /** Throttled lazy tick for read paths (status/heartbeat) and maintenance. */
  async function tick({ force = false } = {}) {
    if (!force && Date.now() - lastTick < 1500) return;
    lastTick = Date.now();
    const notes = [];
    await locked((t, c) => advance(t, c, notes)); publish(notes);
  }

  async function activate(t, resId, c, notes) {
    const r = await t.maybeOne(`UPDATE reservations SET state = 'active', activated_at = now(), ends_at = now() + make_interval(mins => $2::int), last_heartbeat_at = now(), updated_at = now()
                                 WHERE id = $1 AND state = 'reserved' RETURNING id, user_id, slot_id, ends_at`, [resId, c["premium.access_minutes"]]);
    if (!r) return null;
    await t.query("INSERT INTO entitlements (reservation_id, user_id, slot_id, token_hash, ends_at) VALUES ($1,$2,$3,$4,$5)", [r.id, r.user_id, r.slot_id, sha256(randomToken(32)), r.ends_at]);
    await analytics.safe(t, "premium.activated", { userId: r.user_id });
    notes.push({ userId: r.user_id, state: "active" });
    return r;
  }

  /* ------------------------------------------------------------------ player-facing */
  async function statusOf(q, userId) {
    const c = await settings.all();
    const r = await q.maybeOne(
      `SELECT r.*, extract(epoch FROM (r.ends_at - now()))::int AS secs_left, extract(epoch FROM (r.offer_expires_at - now()))::int AS offer_secs, extract(epoch FROM (r.reserve_expires_at - now()))::int AS reserve_secs,
              (SELECT count(*)::int FROM reservations w WHERE w.state = 'waiting' AND w.queue_seq < r.queue_seq) AS ahead
         FROM reservations r WHERE r.user_id = $1 AND (r.state <> 'ended' OR r.ended_at > now() - interval '10 minutes') ORDER BY (r.state = 'ended'), r.created_at DESC LIMIT 1`, [userId]);
    const cap = await capacity(q, c);
    const queueLength = (await q.one("SELECT count(*)::int AS n FROM reservations WHERE state = 'waiting'")).n;
    const base = { enabled: c["flags.premium_enabled"], capacity: { total: cap.total, used: cap.used, free: Math.max(0, cap.total - cap.used) }, queueLength, queueEnabled: c["premium.queue_enabled"], adsRequired: c["premium.ads_required"], accessMinutes: c["premium.access_minutes"] };
    if (!r) return { ...base, state: "none" };
    const hb = { waiting: c["premium.queue_heartbeat_s"], offered: c["premium.queue_heartbeat_s"], reserved: c["premium.reservation_heartbeat_s"], active: c["premium.active_heartbeat_s"] }[r.state] || null;
    const out = { ...base, state: r.state, reservationId: r.id, heartbeatEverySec: hb, adsVerified: r.ads_verified };
    if (r.state === "waiting") { out.position = r.ahead + 1; out.ahead = r.ahead; }
    if (r.state === "offered") { out.offerSecondsLeft = Math.max(0, r.offer_secs); }
    if (r.state === "reserved") { out.reserveSecondsLeft = Math.max(0, r.reserve_secs); out.adsRemaining = Math.max(0, c["premium.ads_required"] - r.ads_verified); }
    if (r.state === "active") { out.secondsLeft = Math.max(0, r.secs_left); out.endsAt = r.ends_at; }
    if (r.state === "ended") { out.endReason = r.end_reason; }
    return out;
  }

  async function join(user, ctx) {
    const c0 = await settings.all();
    if (!c0["flags.premium_enabled"]) throw new HttpError(403, "premium_disabled", "Premium Content isn't available right now.");
    const notes = [];
    const res = await locked(async (t, c) => {
      const u = await t.one("SELECT status, email_verified_at FROM users WHERE id = $1", [user.userId]);
      if (u.status !== "active") throw new HttpError(403, "suspended", "This account can't use premium access.");
      if (c["premium.requires_verified_account"] && !u.email_verified_at) throw new HttpError(403, "verify_email", "Confirm your email address first.");
      await advance(t, c, notes);
      const open = await t.maybeOne("SELECT id FROM reservations WHERE user_id = $1 AND state <> 'ended'", [user.userId]);
      if (open) return { existing: true };
      const recent = (await t.one("SELECT count(*)::int AS n FROM reservations WHERE user_id = $1 AND created_at > now() - interval '1 hour'", [user.userId])).n;
      if (recent >= c["premium.max_reservations_per_hour"]) throw new HttpError(429, "too_many_reservations", "You've started several sessions recently. Try again a bit later.", { retryAfter: 600 });
      const cap = await capacity(t, c);
      if (cap.total < 1) throw new HttpError(409, "no_capacity", "Premium isn't available right now.");
      const waiting = (await t.one("SELECT count(*)::int AS n FROM reservations WHERE state = 'waiting'")).n;
      const immediate = cap.used < cap.total && waiting === 0;
      if (!immediate && !c["premium.queue_enabled"]) throw new HttpError(409, "full", "All premium slots are in use right now.");
      const r = await t.one("INSERT INTO reservations (user_id, state) VALUES ($1, 'waiting') RETURNING id", [user.userId]);
      await analytics.safe(t, "premium.joined", { userId: user.userId, props: { queued: !immediate } });
      await advance(t, c, notes);
      if (immediate) await acceptIn(t, user.userId, c, notes, true);       // the user is here right now: no separate "accept" step
      await audit(t, { actorType: "user", actorId: user.userId, action: "premium.join", targetType: "reservation", targetId: r.id }, ctx);
      return { existing: false };
    });
    publish(notes);
    return statusOf(db, user.userId);
  }

  /** offered -> reserved (inside a locked tx). Applies carried-over ad credit. */
  async function acceptIn(t, userId, c, notes, quiet) {
    const credit = await t.maybeOne("DELETE FROM user_ad_credits WHERE user_id = $1 RETURNING ads, expires_at > now() AS live", [userId]);
    const carried = credit && credit.live && c["premium.carry_partial_ads"] ? Math.min(credit.ads, c["premium.ads_required"] - 1) : 0;
    const r = await t.maybeOne(`UPDATE reservations SET state = 'reserved', reserved_at = now(), reserve_expires_at = now() + make_interval(secs => $2::int), ads_verified = $3, last_heartbeat_at = now(), updated_at = now()
                                 WHERE user_id = $1 AND state = 'offered' AND offer_expires_at > now() RETURNING id`, [userId, c["premium.reservation_ad_window_s"], carried]);
    if (!r && !quiet) throw new HttpError(409, "offer_gone", "That offer is no longer available.");
    if (r) notes.push({ userId, state: "reserved" });
    return r;
  }
  async function accept(user, ctx) {
    const notes = [];
    await locked(async (t, c) => { await advance(t, c, notes); await acceptIn(t, user.userId, c, notes, false); await audit(t, { actorType: "user", actorId: user.userId, action: "premium.accept", targetType: "user", targetId: user.userId }, ctx); });
    publish(notes); return statusOf(db, user.userId);
  }
  async function leave(user, ctx) {
    const notes = [];
    await locked(async (t, c) => { await endWhere(t, "user_id = $2", [user.userId], "user_left", c, notes); await advance(t, c, notes); await audit(t, { actorType: "user", actorId: user.userId, action: "premium.leave", targetType: "user", targetId: user.userId }, ctx); });
    publish(notes); return statusOf(db, user.userId);
  }
  async function heartbeat(user) {
    const r = await db.query("UPDATE reservations SET last_heartbeat_at = now() WHERE user_id = $1 AND state <> 'ended'", [user.userId]);
    if (r.rowCount) await tick();
    return statusOf(db, user.userId);
  }
  async function status(user) { await tick(); return statusOf(db, user.userId); }

  /** Active entitlement -> where to go. Rotates the one-time launch token each call. */
  async function launch(user, ctx) {
    const e = await db.maybeOne(`SELECT e.id, e.ends_at, s.provider_id FROM entitlements e JOIN reservations r ON r.id = e.reservation_id JOIN premium_slots s ON s.id = e.slot_id
                                  WHERE e.user_id = $1 AND e.revoked_at IS NULL AND e.ends_at > now() AND r.state = 'active'`, [user.userId]);
    if (!e) throw new HttpError(403, "no_entitlement", "You don't have an active premium session.");
    const token = randomToken(24);
    await db.query("UPDATE entitlements SET token_hash = $2 WHERE id = $1", [e.id, sha256(token)]);
    const o = await db.maybeOne(`SELECT o.title, COALESCE(o.landing_url, p.landing_url) AS url FROM premium_offerings o JOIN providers p ON p.id = o.provider_id
                                  WHERE o.provider_id = $1 AND o.active AND p.status = 'active' ORDER BY o.sort_order, o.title LIMIT 1`, [e.provider_id]);
    await analytics.safe(db, "premium.launch", { userId: user.userId });
    return { url: o ? o.url : null, title: o ? o.title : null, token, endsAt: e.ends_at };
  }
  /** For an authorized provider's own landing page: is this launch token currently valid? */
  async function verifyToken(token) {
    if (typeof token !== "string" || token.length < 20 || token.length > 80) return { valid: false };
    const e = await db.maybeOne("SELECT ends_at FROM entitlements WHERE token_hash = $1 AND revoked_at IS NULL AND ends_at > now()", [sha256(token)]);
    return e ? { valid: true, endsAt: e.ends_at } : { valid: false };
  }
  async function endForUser(userId, reason) {
    const notes = []; await locked(async (t, c) => { await endWhere(t, "user_id = $2", [userId], reason, c, notes); await advance(t, c, notes); }); publish(notes);
  }

  /* ------------------------------------------------------------------ admin-facing */
  async function adminSnapshot() {
    await tick({ force: true });
    const c = await settings.all();
    const cap = await capacity(db, c);
    const slots = await db.rows(
      `SELECT s.id, s.label, s.state, s.provider_id, p.name AS provider, p.status AS provider_status, s.authorization_id, a.status AS auth_status, a.valid_until,
              r.id AS reservation_id, r.state AS reservation_state, r.ends_at, r.offer_expires_at, r.reserve_expires_at, u.email AS user_email
         FROM premium_slots s JOIN providers p ON p.id = s.provider_id LEFT JOIN provider_authorizations a ON a.id = s.authorization_id
         LEFT JOIN reservations r ON r.slot_id = s.id AND r.state IN ${LIVE} LEFT JOIN users u ON u.id = r.user_id ORDER BY s.created_at, s.id`);
    const queue = await db.rows(
      `SELECT r.id, r.queue_seq, r.enqueued_at, r.last_heartbeat_at, u.email, extract(epoch FROM now() - r.enqueued_at)::int AS waited_s,
              row_number() OVER (ORDER BY r.queue_seq)::int AS position
         FROM reservations r JOIN users u ON u.id = r.user_id WHERE r.state = 'waiting' ORDER BY r.queue_seq`);
    const recent = await db.rows(
      `SELECT r.id, u.email, r.state, r.end_reason, r.ads_verified, r.enqueued_at, r.activated_at, r.ended_at FROM reservations r JOIN users u ON u.id = r.user_id ORDER BY r.created_at DESC LIMIT 25`);
    return { capacity: cap, settings: { adsRequired: c["premium.ads_required"], accessMinutes: c["premium.access_minutes"], capacity: c["premium.capacity"], queueEnabled: c["premium.queue_enabled"] }, slots, queue, recent };
  }
  async function adminEnd(reservationId, ctx) {
    const notes = []; let ended = 0;
    await locked(async (t, c) => { ended = (await endWhere(t, "id = $2", [reservationId], "admin", c, notes)).length; await advance(t, c, notes);
      if (ended) await audit(t, { actorType: "admin", actorId: ctx.admin.id, action: "admin.premium.end", targetType: "reservation", targetId: reservationId }, ctx); });
    publish(notes); return ended > 0;
  }
  async function adminClearQueue(ctx) {
    const notes = []; let n = 0;
    await locked(async (t, c) => { n = (await endWhere(t, "state = 'waiting'", [], "admin", c, notes)).length; await audit(t, { actorType: "admin", actorId: ctx.admin.id, action: "admin.premium.clear_queue", meta: { removed: n } }, ctx); });
    publish(notes); return n;
  }
  /** Run after any admin change that can free or remove capacity (slot toggled, settings changed). */
  async function reconcile() { await tick({ force: true }); }

  return { join, accept, leave, heartbeat, status, launch, verifyToken, endForUser, tick, reconcile, adminSnapshot, adminEnd, adminClearQueue,
    /* used by ads.js (caller holds the lock) */ locked, advance, activate, endWhere, publish, statusOf };
}
module.exports = { createPremium };
