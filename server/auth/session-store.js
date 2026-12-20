"use strict";
/* Player (end-user) sessions: same design as the admin sessions — random token in an HttpOnly cookie, only its SHA-256 in
   the database, revocable, idle + absolute expiry, per-session CSRF token — but with the player's own cookie name and limits. */
const { randomToken, sha256 } = require("../util/crypto");
const { parseCookies } = require("./admin-session");
const TOUCH_EVERY_MS = 60 * 1000;

function createUserSessions({ db, config, settings }) {
  const name = config.userCookieName;
  const cookie = (token, maxAge) => `${name}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${config.cookieSecure ? "; Secure" : ""}`;

  async function create(userId, ctx, q = db) {
    const [days, idleDays, maxN] = await Promise.all([settings.get("users.session_days"), settings.get("users.session_idle_days"), settings.get("users.max_sessions")]);
    const token = randomToken(32), csrf = randomToken(24);
    const run = async (t) => {
      await t.query("SELECT pg_advisory_xact_lock(hashtext('mv_user_sessions:' || $1::text))", [userId]);
      await t.query(`UPDATE user_sessions SET revoked_at = now(), revoked_reason = 'session_limit'
                      WHERE id IN (SELECT id FROM user_sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY created_at DESC OFFSET $2)`, [userId, Math.max(0, maxN - 1)]);
      return t.one(`INSERT INTO user_sessions (user_id, token_hash, csrf_token, expires_at, idle_expires_at, ip_hash, user_agent)
                    VALUES ($1, $2, $3, now() + make_interval(days => $4::int), LEAST(now() + make_interval(days => $5::int), now() + make_interval(days => $4::int)), $6, $7) RETURNING id`,
        [userId, sha256(token), csrf, days, idleDays, ctx.ipHash, ctx.userAgent ? String(ctx.userAgent).slice(0, 200) : null]);
    };
    const row = q.tx ? await q.tx(run) : await run(q);
    return { token, csrfToken: csrf, id: row.id, maxAgeSec: days * 86400 };
  }

  async function fromRequest(cookieHeaderValue) {
    const token = parseCookies(cookieHeaderValue)[name];
    if (!token || token.length < 20 || token.length > 100) return null;
    const s = await db.maybeOne(
      `SELECT s.id, s.user_id, s.csrf_token, s.last_seen_at, u.email, u.display_name, u.email_verified_at, u.status
         FROM user_sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND s.idle_expires_at > now() AND u.status = 'active'`, [sha256(token)]);
    if (!s) return null;
    if (Date.now() - new Date(s.last_seen_at).getTime() > TOUCH_EVERY_MS) {
      const idleDays = await settings.get("users.session_idle_days");
      await db.query("UPDATE user_sessions SET last_seen_at = now(), idle_expires_at = LEAST(now() + make_interval(days => $2::int), expires_at) WHERE id = $1 AND revoked_at IS NULL", [s.id, idleDays]);
    }
    return { id: s.id, userId: s.user_id, email: s.email, displayName: s.display_name, verified: !!s.email_verified_at, csrfToken: s.csrf_token };
  }
  const revoke = async (id, reason, q = db) => (await q.query("UPDATE user_sessions SET revoked_at = now(), revoked_reason = $2 WHERE id = $1 AND revoked_at IS NULL", [id, reason])).rowCount > 0;
  const revokeAll = async (userId, reason, q = db) => (await q.query("UPDATE user_sessions SET revoked_at = now(), revoked_reason = $2 WHERE user_id = $1 AND revoked_at IS NULL", [userId, reason])).rowCount;
  return { create, fromRequest, revoke, revokeAll, cookieSet: cookie, cookieClear: () => cookie("", 0) };
}
module.exports = { createUserSessions };
