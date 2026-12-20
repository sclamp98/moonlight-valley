"use strict";
/* Server-side admin sessions.

   The cookie holds a random 256-bit token; the database stores only its SHA-256, so a database leak cannot be replayed
   as a login. Sessions are revocable (logout, "revoke" in the dashboard, password rotation), expire absolutely and
   after an idle period, and each carries its own CSRF token. Limits are read from the settings registry. */
const { randomToken, sha256 } = require("../util/crypto");

const TOUCH_EVERY_MS = 60 * 1000;      // sliding idle timeout is refreshed at most once a minute

function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const i = part.indexOf("="); if (i < 0) continue;
    const k = part.slice(0, i).trim(); if (!k || k in out) continue;
    let v = part.slice(i + 1).trim(); if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    try { out[k] = decodeURIComponent(v); } catch (e) { /* ignore a malformed cookie */ }
  }
  return out;
}

function cookieHeader(config, token, maxAgeSec) {
  // __Host- prefix (when Secure): no Domain attribute, Path=/, Secure — the browser enforces all three.
  return `${config.adminCookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${config.cookieSecure ? "; Secure" : ""}`;
}

function createAdminSessions({ db, config, settings }) {
  async function create(adminId, ctx) {
    const [maxHours, idleMin, maxSessions] = await Promise.all([
      settings.get("security.admin_session_max_hours"), settings.get("security.admin_idle_timeout_min"), settings.get("security.admin_max_sessions")]);
    const token = randomToken(32), csrf = randomToken(24);
    const row = await db.tx(async (t) => {
      await t.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["mv_admin_sessions"]);
      // Keep at most (max - 1) older sessions: revoke the oldest ones so this new one makes it exactly `max`.
      await t.query(
        `UPDATE admin_sessions SET revoked_at = now(), revoked_reason = 'session_limit'
          WHERE id IN (SELECT id FROM admin_sessions WHERE admin_user_id = $1 AND revoked_at IS NULL AND expires_at > now() AND idle_expires_at > now()
                       ORDER BY created_at DESC OFFSET $2)`, [adminId, Math.max(0, maxSessions - 1)]);
      return t.one(
        `INSERT INTO admin_sessions (admin_user_id, token_hash, csrf_token, expires_at, idle_expires_at, ip_hash, user_agent)
         VALUES ($1, $2, $3, now() + make_interval(hours => $4::int), LEAST(now() + make_interval(mins => $5::int), now() + make_interval(hours => $4::int)), $6, $7)
         RETURNING id, expires_at, idle_expires_at`,
        [adminId, sha256(token), csrf, maxHours, idleMin, ctx.ipHash, ctx.userAgent ? String(ctx.userAgent).slice(0, 200) : null]);
    });
    return { token, csrfToken: csrf, id: row.id, expiresAt: row.expires_at, idleExpiresAt: row.idle_expires_at, maxAgeSec: maxHours * 3600 };
  }

  /** Resolve the request's cookie to a live session (or null). Slides the idle timeout. */
  async function fromRequest(cookieHeaderValue) {
    const token = parseCookies(cookieHeaderValue)[config.adminCookieName];
    if (!token || token.length < 20 || token.length > 100) return null;
    const s = await db.maybeOne(
      `SELECT s.id, s.admin_user_id, s.csrf_token, s.created_at, s.last_seen_at, s.expires_at, s.idle_expires_at, a.email
         FROM admin_sessions s JOIN admin_users a ON a.id = s.admin_user_id
        WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND s.idle_expires_at > now()`, [sha256(token)]);
    if (!s) return null;
    if (Date.now() - new Date(s.last_seen_at).getTime() > TOUCH_EVERY_MS) {
      const idleMin = await settings.get("security.admin_idle_timeout_min");
      const t = await db.maybeOne(
        `UPDATE admin_sessions SET last_seen_at = now(), idle_expires_at = LEAST(now() + make_interval(mins => $2::int), expires_at)
          WHERE id = $1 AND revoked_at IS NULL RETURNING idle_expires_at`, [s.id, idleMin]);
      if (t) s.idle_expires_at = t.idle_expires_at;
    }
    return { id: s.id, adminId: s.admin_user_id, email: s.email, csrfToken: s.csrf_token, expiresAt: s.expires_at, idleExpiresAt: s.idle_expires_at, createdAt: s.created_at };
  }

  async function revoke(id, reason, q = db) {
    const r = await q.query("UPDATE admin_sessions SET revoked_at = now(), revoked_reason = $2 WHERE id = $1 AND revoked_at IS NULL", [id, reason]);
    return r.rowCount > 0;
  }
  async function revokeAll(adminId, reason, q = db) {
    const r = await q.query("UPDATE admin_sessions SET revoked_at = now(), revoked_reason = $2 WHERE admin_user_id = $1 AND revoked_at IS NULL", [adminId, reason]);
    return r.rowCount;
  }
  async function list(adminId) {
    return db.rows(
      `SELECT id, created_at, last_seen_at, expires_at, idle_expires_at, ip_hash, user_agent
         FROM admin_sessions WHERE admin_user_id = $1 AND revoked_at IS NULL AND expires_at > now() AND idle_expires_at > now() ORDER BY created_at DESC`, [adminId]);
  }

  return { create, fromRequest, revoke, revokeAll, list, cookieSet: (token, maxAgeSec) => cookieHeader(config, token, maxAgeSec), cookieClear: () => cookieHeader(config, "", 0) };
}

module.exports = { createAdminSessions, parseCookies };
