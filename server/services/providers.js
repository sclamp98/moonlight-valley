"use strict";
/* Provider management for Premium Access.

   A "provider" is a legitimate source of premium content that the project is AUTHORIZED to offer (a licensed partner, an
   owned catalogue, a written-permission arrangement). The database enforces that a pool slot can only be enabled while it
   points at an approved, in-date authorization of an active provider (see migration 0004). This service never stores or hands
   out anyone's personal subscription credentials: players are sent to the provider's own landing page, and an optional API
   credential for a partner integration is stored sealed (AES-256-GCM) and is never returned by any endpoint. */
const crypto = require("crypto");
const { HttpError, notFound } = require("../http/errors");
const { audit } = require("../audit");

const MSG = { 23514: "That change breaks a rule: ", 23505: "That value is already in use.", 23503: "Something still refers to this item." };
function mapDb(e) {
  if (e && e.code === "23514" && /^slot cannot be enabled/.test(e.message || "")) return new HttpError(422, "not_authorized", e.message);
  if (e && e.code === "23514" && /providers_active_has_landing/.test(e.constraint || e.message || "")) return new HttpError(422, "needs_landing_url", "An active provider needs a landing page URL.");
  if (e && e.code === "23505") return new HttpError(409, "conflict", MSG[23505]);
  if (e && e.code === "23503") return new HttpError(409, "in_use", MSG[23503]);
  return e;
}

function createProviders(services) {
  const { db, premium, box } = services;
  const A = (ctx, action, id, meta) => audit(db, { actorType: "admin", actorId: ctx.admin.id, action, targetType: action.split(".")[1], targetId: id, meta }, ctx);
  const pubProvider = (p) => ({ id: p.id, slug: p.slug, name: p.name, kind: p.kind, status: p.status, landingUrl: p.landing_url, description: p.description, hasSecret: !!p.secret_enc, createdAt: p.created_at, updatedAt: p.updated_at });
  const wrap = async (fn) => { try { return await fn(); } catch (e) { throw mapDb(e); } };

  return {
    /* ----- providers ----- */
    listProviders: async () => (await db.rows(`SELECT p.*, (SELECT count(*)::int FROM provider_authorizations a WHERE a.provider_id = p.id AND a.status = 'approved' AND (a.valid_until IS NULL OR a.valid_until > now())) AS approved_auths,
                                                  (SELECT count(*)::int FROM premium_slots s WHERE s.provider_id = p.id AND s.state = 'enabled') AS enabled_slots FROM providers p ORDER BY p.created_at`)).map((p) => ({ ...pubProvider(p), approvedAuthorizations: p.approved_auths, enabledSlots: p.enabled_slots })),
    createProvider: (v, ctx) => wrap(async () => {
      const id = crypto.randomUUID();
      const p = await db.one(`INSERT INTO providers (id, slug, name, kind, landing_url, description, secret_enc) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [id, v.slug, v.name, v.kind, v.landingUrl || null, v.description || "", v.apiSecret ? box.seal(v.apiSecret, "provider:" + id) : null]);
      await A(ctx, "admin.provider.create", id, { slug: v.slug, kind: v.kind }); return pubProvider(p);
    }),
    updateProvider: (id, v, ctx) => wrap(async () => {
      const cur = await db.maybeOne("SELECT * FROM providers WHERE id = $1", [id]); if (!cur) throw notFound();
      const p = await db.one(`UPDATE providers SET name = $2, landing_url = $3, description = $4, status = $5, secret_enc = $6, updated_at = now() WHERE id = $1 RETURNING *`,
        [id, v.name ?? cur.name, v.landingUrl === undefined ? cur.landing_url : v.landingUrl, v.description ?? cur.description, v.status ?? cur.status,
          v.apiSecret === undefined ? cur.secret_enc : (v.apiSecret ? box.seal(v.apiSecret, "provider:" + id) : null)]);
      await A(ctx, "admin.provider.update", id, { status: v.status, secretChanged: v.apiSecret !== undefined });
      if (v.status && v.status !== "active") await premium.reconcile();          // slots were disabled by the trigger: end their reservations now
      return pubProvider(p);
    }),
    deleteProvider: (id, ctx) => wrap(async () => { const r = await db.query("DELETE FROM providers WHERE id = $1", [id]); if (!r.rowCount) throw notFound(); await A(ctx, "admin.provider.delete", id); }),

    /* ----- authorizations ----- */
    listAuthorizations: (providerId) => db.rows(`SELECT a.id, a.provider_id AS "providerId", a.basis, a.reference, a.max_concurrent AS "maxConcurrent", a.status, a.valid_from AS "validFrom", a.valid_until AS "validUntil", a.approved_at AS "approvedAt", a.revoked_at AS "revokedAt",
        (SELECT count(*)::int FROM premium_slots s WHERE s.authorization_id = a.id AND s.state = 'enabled') AS "enabledSlots" FROM provider_authorizations a WHERE ($1::uuid IS NULL OR a.provider_id = $1) ORDER BY a.created_at DESC`, [providerId || null]),
    createAuthorization: (v, ctx) => wrap(async () => {
      const a = await db.one(`INSERT INTO provider_authorizations (provider_id, basis, reference, max_concurrent, valid_from, valid_until) VALUES ($1,$2,$3,$4, COALESCE($5::timestamptz, now()), $6) RETURNING id`, [v.providerId, v.basis, v.reference, v.maxConcurrent, v.validFrom || null, v.validUntil || null]);
      await A(ctx, "admin.authorization.create", a.id, { providerId: v.providerId, basis: v.basis }); return a.id;
    }),
    /** pending -> approved, approved -> revoked. Approval is a deliberate admin act and is audited with the evidence reference. */
    setAuthorizationStatus: (id, status, ctx) => wrap(async () => {
      const r = status === "approved"
        ? await db.maybeOne("UPDATE provider_authorizations SET status = 'approved', approved_at = now(), revoked_at = NULL WHERE id = $1 AND status = 'pending' RETURNING id, reference", [id])
        : await db.maybeOne("UPDATE provider_authorizations SET status = 'revoked', revoked_at = now() WHERE id = $1 AND status <> 'revoked' RETURNING id, reference", [id]);
      if (!r) throw new HttpError(409, "bad_state", status === "approved" ? "Only a pending authorization can be approved." : "Already revoked.");
      await A(ctx, "admin.authorization." + status, id, { reference: r.reference });
      if (status === "revoked") await premium.reconcile();
    }),
    updateAuthorization: (id, v, ctx) => wrap(async () => {
      const r = await db.maybeOne(`UPDATE provider_authorizations SET max_concurrent = COALESCE($2, max_concurrent), valid_until = CASE WHEN $3::boolean THEN $4::timestamptz ELSE valid_until END, reference = COALESCE($5, reference) WHERE id = $1 RETURNING id`,
        [id, v.maxConcurrent ?? null, v.validUntil !== undefined, v.validUntil ?? null, v.reference ?? null]);
      if (!r) throw notFound(); await A(ctx, "admin.authorization.update", id); await premium.reconcile();
    }),

    /* ----- pool slots ----- */
    createSlot: (v, ctx) => wrap(async () => {
      const s = await db.one("INSERT INTO premium_slots (label, provider_id, authorization_id, state) VALUES ($1,$2,$3,$4) RETURNING id", [v.label, v.providerId, v.authorizationId || null, v.enabled ? "enabled" : "disabled"]);
      await A(ctx, "admin.slot.create", s.id, { label: v.label, enabled: !!v.enabled }); if (v.enabled) await premium.reconcile(); return s.id;
    }),
    setSlot: (id, v, ctx) => wrap(async () => {
      const r = await db.maybeOne(`UPDATE premium_slots SET label = COALESCE($2, label), authorization_id = CASE WHEN $3::boolean THEN $4::uuid ELSE authorization_id END, state = COALESCE($5, state), updated_at = now() WHERE id = $1 RETURNING id`,
        [id, v.label ?? null, v.authorizationId !== undefined, v.authorizationId ?? null, v.enabled === undefined ? null : (v.enabled ? "enabled" : "disabled")]);
      if (!r) throw notFound(); await A(ctx, "admin.slot.update", id, { enabled: v.enabled }); await premium.reconcile();
    }),
    deleteSlot: (id, ctx) => wrap(async () => {
      const live = await db.maybeOne("SELECT 1 AS x FROM reservations WHERE slot_id = $1 AND state IN ('offered','reserved','active')", [id]);
      if (live) throw new HttpError(409, "in_use", "A player is using this slot. Disable it first.");
      const r = await db.query("DELETE FROM premium_slots WHERE id = $1", [id]); if (!r.rowCount) throw notFound(); await A(ctx, "admin.slot.delete", id);
    }),

    /* ----- offerings (what players see under Premium Content) ----- */
    listOfferings: (activeOnly) => db.rows(`SELECT o.id, o.provider_id AS "providerId", p.name AS provider, o.title, o.description, COALESCE(o.landing_url, p.landing_url) AS "landingUrl", o.poster_asset_id AS "posterAssetId", o.active, o.sort_order AS "sortOrder"
        FROM premium_offerings o JOIN providers p ON p.id = o.provider_id WHERE (NOT $1::boolean OR (o.active AND p.status = 'active')) ORDER BY o.sort_order, o.title`, [!!activeOnly]),
    createOffering: (v, ctx) => wrap(async () => {
      const o = await db.one("INSERT INTO premium_offerings (provider_id, title, description, landing_url, active, sort_order) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [v.providerId, v.title, v.description || "", v.landingUrl || null, v.active !== false, v.sortOrder || 0]);
      await A(ctx, "admin.offering.create", o.id, { title: v.title }); return o.id;
    }),
    updateOffering: (id, v, ctx) => wrap(async () => {
      const r = await db.maybeOne(`UPDATE premium_offerings SET title = COALESCE($2, title), description = COALESCE($3, description), landing_url = CASE WHEN $4::boolean THEN $5 ELSE landing_url END, active = COALESCE($6, active), sort_order = COALESCE($7, sort_order), updated_at = now() WHERE id = $1 RETURNING id`,
        [id, v.title ?? null, v.description ?? null, v.landingUrl !== undefined, v.landingUrl ?? null, v.active ?? null, v.sortOrder ?? null]);
      if (!r) throw notFound(); await A(ctx, "admin.offering.update", id);
    }),
    deleteOffering: (id, ctx) => wrap(async () => { const r = await db.query("DELETE FROM premium_offerings WHERE id = $1", [id]); if (!r.rowCount) throw notFound(); await A(ctx, "admin.offering.delete", id); }),
  };
}
module.exports = { createProviders };
