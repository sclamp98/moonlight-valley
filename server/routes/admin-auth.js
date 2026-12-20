"use strict";
/* Admin authentication.
     POST /admin/auth/login   { email, password }  -> sets the session cookie, returns the CSRF token
     POST /admin/auth/logout  {}                    -> revokes the session (needs the CSRF token)
     GET  /admin/auth/me                            -> current session + a fresh look at the CSRF token (so a page reload can recover it)

   Login hardening: per-IP rate limits, a lockout after repeated failures for the real account, identical responses
   for "wrong password" and "unknown email", and the same hashing work in both cases. Every attempt is audited. */
const { HttpError } = require("../http/errors");
const { audit } = require("../audit");
const pw = require("../auth/password");
const { hitAll } = require("../services/ratelimit");

const LOGIN_LIMITS = [[8, 60], [30, 3600]];          // per IP: 8 per minute, 30 per hour
const LOGIN_GLOBAL = [[200, 60]];                    // whole system: blunts a distributed guessing run
const BAD_LOGIN = () => new HttpError(401, "invalid_credentials", "Incorrect email or password.");

function register(route, { db, settings, installState, sessions }) {
  route("POST", "/admin/auth/login", {}, async (ctx) => {
    const b = await ctx.json(4096);
    const email = typeof b.email === "string" ? b.email.trim().toLowerCase() : "";
    const password = typeof b.password === "string" ? b.password : "";
    if (!email || email.length > 254 || !password || password.length > pw.MAX_PASSWORD_LEN) throw new HttpError(400, "bad_request", "Enter your email and password.");

    const g = await hitAll(db, "login-global", "all", LOGIN_GLOBAL);
    const l = g.ok ? await hitAll(db, "login", ctx.ipHash || ctx.ip, LOGIN_LIMITS) : g;
    if (!l.ok) { await audit(db, { actorType: "admin", action: "admin.login", outcome: "denied", meta: { reason: "rate_limited" } }, ctx); throw new HttpError(429, "rate_limited", "Too many sign-in attempts. Wait a moment and try again.", { retryAfter: l.retryAfter }); }

    const st = await installState.check();
    if (!st.ok) throw new HttpError(503, "not_installed", "Admin sign-in isn't available until installation is complete.");

    const admin = await db.maybeOne("SELECT id, email, password_hash, failed_login_count, locked_until FROM admin_users WHERE email = $1", [email]);
    if (admin && admin.locked_until && new Date(admin.locked_until) > new Date()) {
      await audit(db, { actorType: "admin", actorId: admin.id, action: "admin.login", outcome: "denied", meta: { reason: "locked" } }, ctx);
      const wait = Math.max(1, Math.ceil((new Date(admin.locked_until) - Date.now()) / 1000));
      throw new HttpError(429, "locked", "Too many failed attempts. Try again later.", { retryAfter: wait });
    }
    // Always do one full hash verification, against a dummy hash when the account doesn't match, so timing doesn't reveal which emails exist.
    const ok = await pw.verifyPassword(admin ? admin.password_hash : await pw.dummyHash(), password);

    if (!admin || !ok) {
      if (admin) {
        const [threshold, minutes] = await Promise.all([settings.get("security.admin_lockout_threshold"), settings.get("security.admin_lockout_minutes")]);
        const r = await db.one(
          `UPDATE admin_users SET failed_login_count = failed_login_count + 1,
                  locked_until = CASE WHEN failed_login_count + 1 >= $2 THEN now() + make_interval(mins => $3::int) ELSE locked_until END,
                  updated_at = now() WHERE id = $1 RETURNING failed_login_count, locked_until`, [admin.id, threshold, minutes]);
        await audit(db, { actorType: "admin", actorId: admin.id, action: "admin.login", outcome: "failure", meta: { reason: "bad_password", failures: r.failed_login_count, locked: !!r.locked_until } }, ctx);
      } else {
        await audit(db, { actorType: "admin", action: "admin.login", outcome: "failure", meta: { reason: "unknown_email" } }, ctx);
      }
      throw BAD_LOGIN();
    }

    if (pw.needsRehash(admin.password_hash)) {            // upgrade legacy scrypt (or weaker parameters) to argon2id, only if nothing changed meanwhile
      try { await db.query("UPDATE admin_users SET password_hash = $3, updated_at = now() WHERE id = $1 AND password_hash = $2", [admin.id, admin.password_hash, await pw.hashPassword(password)]); }
      catch (e) { ctx.services.log.error("[mv-v1] password rehash failed:", String(e.message).slice(0, 120)); }
    }
    await db.query("UPDATE admin_users SET failed_login_count = 0, locked_until = NULL, last_login_at = now() WHERE id = $1", [admin.id]);
    const s = await sessions.create(admin.id, ctx);
    await audit(db, { actorType: "admin", actorId: admin.id, action: "admin.login", outcome: "success", targetType: "admin_session", targetId: s.id }, ctx);
    ctx.res.setHeader("Set-Cookie", sessions.cookieSet(s.token, s.maxAgeSec));
    return { ok: true, admin: { email: admin.email }, csrfToken: s.csrfToken, expiresAt: s.expiresAt, idleExpiresAt: s.idleExpiresAt };
  });

  route("POST", "/admin/auth/logout", { auth: "admin" }, async (ctx) => {
    await sessions.revoke(ctx.session.id, "logout");
    await audit(db, { actorType: "admin", actorId: ctx.admin.id, action: "admin.logout", targetType: "admin_session", targetId: ctx.session.id }, ctx);
    ctx.res.setHeader("Set-Cookie", sessions.cookieClear());
    return { ok: true };
  });

  route("GET", "/admin/auth/me", { auth: "admin" }, async (ctx) => ({
    authenticated: true, admin: { email: ctx.admin.email }, csrfToken: ctx.session.csrfToken,
    session: { id: ctx.session.id, expiresAt: ctx.session.expiresAt, idleExpiresAt: ctx.session.idleExpiresAt },
  }));
}

module.exports = { register };
