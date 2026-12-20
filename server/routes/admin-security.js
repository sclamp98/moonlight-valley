"use strict";
/* Admin "Security and System" data (Phase 0 backend; the dashboard UI arrives in a later phase).
     GET    /admin/security/sessions        active admin sessions
     DELETE /admin/security/sessions/:id    revoke one
     GET    /admin/security/audit           audit log, newest first, cursor paging (?limit&before&action&outcome)
     GET    /admin/security/integrity       installation / "exactly one admin" status and database role advisories */
const { HttpError, badRequest } = require("../http/errors");
const { audit } = require("../audit");
const { verify } = require("../install");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function register(route, { db, sessions }) {
  route("GET", "/admin/security/sessions", { auth: "admin" }, async (ctx) => {
    const rows = await sessions.list(ctx.admin.id);
    return { sessions: rows.map((r) => ({ id: r.id, createdAt: r.created_at, lastSeenAt: r.last_seen_at, expiresAt: r.expires_at, idleExpiresAt: r.idle_expires_at, userAgent: r.user_agent, ipHash: r.ip_hash ? r.ip_hash.slice(0, 8) : null, current: r.id === ctx.session.id })) };
  });

  route("DELETE", "/admin/security/sessions/:id", { auth: "admin" }, async (ctx) => {
    if (!UUID.test(ctx.params.id)) throw badRequest("Bad session id.");
    const owned = await db.maybeOne("SELECT 1 AS x FROM admin_sessions WHERE id = $1 AND admin_user_id = $2", [ctx.params.id, ctx.admin.id]);
    if (!owned) throw new HttpError(404, "not_found", "Not found.");
    const revoked = await sessions.revoke(ctx.params.id, "revoked_by_admin");
    await audit(db, { actorType: "admin", actorId: ctx.admin.id, action: "admin.session.revoke", targetType: "admin_session", targetId: ctx.params.id, meta: { alreadyRevoked: !revoked } }, ctx);
    if (ctx.params.id === ctx.session.id) ctx.res.setHeader("Set-Cookie", sessions.cookieClear());
    return { ok: true, revoked };
  });

  route("GET", "/admin/security/audit", { auth: "admin" }, async (ctx) => {
    const limit = Math.min(200, Math.max(1, parseInt(ctx.query.limit, 10) || 50));
    const before = ctx.query.before ? parseInt(ctx.query.before, 10) : null;
    if (ctx.query.before && !(before > 0)) throw badRequest("Bad cursor.");
    const action = ctx.query.action ? String(ctx.query.action).slice(0, 80) : null;
    const outcome = ["success", "failure", "denied"].includes(ctx.query.outcome) ? ctx.query.outcome : null;
    const rows = await db.rows(
      `SELECT id, at, actor_type, actor_id, action, outcome, target_type, target_id, ip_hash, request_id, meta FROM audit_logs
        WHERE ($1::bigint IS NULL OR id < $1) AND ($2::text IS NULL OR action LIKE $2 || '%') AND ($3::text IS NULL OR outcome = $3)
        ORDER BY id DESC LIMIT $4`, [before, action, outcome, limit + 1]);
    const page = rows.slice(0, limit);
    return { entries: page.map((r) => ({ id: String(r.id), at: r.at, actorType: r.actor_type, actorId: r.actor_id, action: r.action, outcome: r.outcome, targetType: r.target_type, targetId: r.target_id, ipHash: r.ip_hash ? r.ip_hash.slice(0, 8) : null, requestId: r.request_id, meta: r.meta })), next: rows.length > limit ? String(page[page.length - 1].id) : null };
  });

  route("GET", "/admin/security/integrity", { auth: "admin" }, async () => {
    const v = await verify(db);
    return { ok: v.ok, checks: v.checks };
  });
}

module.exports = { register };
