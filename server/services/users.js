"use strict";
/* Player accounts. Email+password (argon2id) and/or Google Sign-In. Never shares code paths with the admin account.

   Anti-abuse choices: registration answers identically whether or not the email exists (no account enumeration);
   login does the same hashing work for unknown emails; per-account lockout + per-IP limits; verification and reset tokens
   are single-use, expire, and only their hash is stored; a password reset revokes every session. */
const { HttpError, badRequest } = require("../http/errors");
const { audit } = require("../audit");
const pw = require("../auth/password");
const { randomToken, sha256 } = require("../util/crypto");
const { hitAll } = require("./ratelimit");

const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$/;
const normEmail = (e) => (typeof e === "string" ? e.trim().toLowerCase() : "");
const cleanName = (n) => (typeof n === "string" ? n.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 60) : "");
const BAD_LOGIN = () => new HttpError(401, "invalid_credentials", "Incorrect email or password.");
const publicUser = (u) => ({ id: u.id, email: u.email, displayName: u.display_name, verified: !!u.email_verified_at, status: u.status, createdAt: u.created_at, lastLoginAt: u.last_login_at });

function createUsers(services) {
  const { db, settings, config } = services;
  const link = (path) => `${config.publicBaseUrl || ""}${path}`;

  async function issueToken(q, userId, purpose, ttlMin) {
    const token = randomToken(32);
    await q.query("UPDATE user_tokens SET used_at = now() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL", [userId, purpose]);   // older links stop working
    await q.query("INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at) VALUES ($1, $2, $3, now() + make_interval(mins => $4::int))", [userId, purpose, sha256(token), ttlMin]);
    return token;
  }
  const mail = (q, userId, to, subject, body) => q.query("INSERT INTO email_outbox (user_id, to_email, subject, body) VALUES ($1, $2, $3, $4)", [userId, to, subject, body]);

  async function sendVerification(q, user) {
    const t = await issueToken(q, user.id, "verify_email", 60 * 24);
    await mail(q, user.id, user.email, "Confirm your Moonlight account", `Welcome!\n\nConfirm your email: ${link("/premium/#verify=" + t)}\n\nThis link works once and expires in 24 hours. If you didn't sign up, ignore this message.`);
  }

  async function startSession(user, ctx) {
    const s = await services.userSessions.create(user.id, ctx);
    ctx.res.setHeader("Set-Cookie", services.userSessions.cookieSet(s.token, s.maxAgeSec));
    return { csrfToken: s.csrfToken };
  }

  return {
    publicUser, normEmail,

    async register(b, ctx) {
      if (!(await settings.get("users.registration_open"))) throw new HttpError(403, "registration_closed", "New accounts are not being accepted right now.");
      const rl = await hitAll(db, "register", ctx.ipHash || ctx.ip, [[5, 3600], [30, 86400]]);
      if (!rl.ok) throw new HttpError(429, "rate_limited", "Too many sign-ups from here. Try again later.", { retryAfter: rl.retryAfter });
      const email = normEmail(b.email), password = typeof b.password === "string" ? b.password : "";
      if (!EMAIL_RE.test(email) || email.length > 254) throw badRequest("Enter a valid email address.");
      const policy = pw.checkPasswordPolicy(password); if (policy) throw badRequest(policy);
      const hash = await pw.hashPassword(password);
      const created = await db.tx(async (t) => {
        const r = await t.maybeOne(`INSERT INTO users (email, password_hash, display_name) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING RETURNING id, email`, [email, hash, cleanName(b.displayName)]);
        if (!r) return null;
        await sendVerification(t, r);
        await services.analytics.safe(t, "user.registered", { userId: r.id });
        await audit(t, { actorType: "user", actorId: r.id, action: "user.register", targetType: "user", targetId: r.id }, ctx);
        return r;
      });
      if (!created) await audit(db, { actorType: "system", action: "user.register", outcome: "denied", meta: { reason: "email_exists" } }, ctx);
      return { ok: true, message: "If that address can be registered, a confirmation email is on its way." };      // identical either way
    },

    async verifyEmail(token, ctx) {
      if (typeof token !== "string" || token.length < 20 || token.length > 100) throw badRequest("This link is not valid.");
      const r = await db.tx(async (t) => {
        const row = await t.maybeOne(`UPDATE user_tokens SET used_at = now() WHERE token_hash = $1 AND purpose = 'verify_email' AND used_at IS NULL AND expires_at > now() RETURNING user_id`, [sha256(token)]);
        if (!row) return null;
        await t.query("UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()), updated_at = now() WHERE id = $1", [row.user_id]);
        await audit(t, { actorType: "user", actorId: row.user_id, action: "user.verify_email", targetType: "user", targetId: row.user_id }, ctx);
        return row;
      });
      if (!r) throw badRequest("This link has expired or was already used. Request a new one.");
      return { ok: true };
    },

    async resendVerification(user, ctx) {
      const rl = await hitAll(db, "resend", user.userId, [[3, 3600]]);
      if (!rl.ok) throw new HttpError(429, "rate_limited", "Please wait before requesting another email.", { retryAfter: rl.retryAfter });
      const u = await db.maybeOne("SELECT id, email, email_verified_at FROM users WHERE id = $1", [user.userId]);
      if (u && !u.email_verified_at) await db.tx((t) => sendVerification(t, u));
      return { ok: true };
    },

    async login(b, ctx) {
      const email = normEmail(b.email), password = typeof b.password === "string" ? b.password : "";
      if (!email || email.length > 254 || !password || password.length > pw.MAX_PASSWORD_LEN) throw badRequest("Enter your email and password.");
      const rl = await hitAll(db, "ulogin", ctx.ipHash || ctx.ip, [[10, 60], [60, 3600]]);
      if (!rl.ok) throw new HttpError(429, "rate_limited", "Too many attempts. Wait a moment.", { retryAfter: rl.retryAfter });
      const u = await db.maybeOne("SELECT * FROM users WHERE email = $1 AND status <> 'deleted'", [email]);
      if (u && u.locked_until && new Date(u.locked_until) > new Date()) throw new HttpError(429, "locked", "Too many failed attempts. Try again later.", { retryAfter: Math.max(1, Math.ceil((new Date(u.locked_until) - Date.now()) / 1000)) });
      const ok = await pw.verifyPassword(u && u.password_hash ? u.password_hash : await pw.dummyHash(), password);
      if (!u || !u.password_hash || !ok) {
        if (u) {
          const [th, mins] = await Promise.all([settings.get("users.login_lockout_threshold"), settings.get("users.login_lockout_minutes")]);
          await db.query(`UPDATE users SET failed_login_count = failed_login_count + 1, locked_until = CASE WHEN failed_login_count + 1 >= $2 THEN now() + make_interval(mins => $3::int) ELSE locked_until END WHERE id = $1`, [u.id, th, mins]);
        }
        await audit(db, { actorType: "user", actorId: u ? u.id : null, action: "user.login", outcome: "failure" }, ctx);
        throw BAD_LOGIN();
      }
      if (u.status === "suspended") throw new HttpError(403, "suspended", "This account is suspended.");
      if (pw.needsRehash(u.password_hash)) { try { await db.query("UPDATE users SET password_hash = $3 WHERE id = $1 AND password_hash = $2", [u.id, u.password_hash, await pw.hashPassword(password)]); } catch (e) { /* best effort */ } }
      await db.query("UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = now() WHERE id = $1", [u.id]);
      const s = await startSession(u, ctx);
      await services.analytics.safe(db, "user.login", { userId: u.id });
      await audit(db, { actorType: "user", actorId: u.id, action: "user.login", targetType: "user", targetId: u.id }, ctx);
      return { ok: true, user: publicUser(u), csrfToken: s.csrfToken };
    },

    async googleLogin(b, ctx) {
      if (!services.google.configured) throw new HttpError(503, "google_not_configured", "Google sign-in isn't set up.");
      const rl = await hitAll(db, "glogin", ctx.ipHash || ctx.ip, [[20, 60]]);
      if (!rl.ok) throw new HttpError(429, "rate_limited", "Too many attempts. Wait a moment.", { retryAfter: rl.retryAfter });
      let g; try { g = await services.google.verifyIdToken(b.idToken); } catch (e) { await audit(db, { actorType: "user", action: "user.google_login", outcome: "failure" }, ctx); throw new HttpError(401, "invalid_token", "Google sign-in failed."); }
      if (!g.emailVerified) throw new HttpError(401, "email_not_verified", "Your Google email isn't verified.");
      const u = await db.tx(async (t) => {
        let row = await t.maybeOne("SELECT * FROM users WHERE google_sub = $1", [g.sub]);
        if (!row) {
          const byEmail = await t.maybeOne("SELECT * FROM users WHERE email = $1 AND status <> 'deleted' FOR UPDATE", [g.email]);
          if (byEmail) row = await t.one("UPDATE users SET google_sub = $2, email_verified_at = COALESCE(email_verified_at, now()), updated_at = now() WHERE id = $1 RETURNING *", [byEmail.id, g.sub]);     // Google asserts the email is verified, so linking is safe
          else {
            if (!(await settings.get("users.registration_open"))) throw new HttpError(403, "registration_closed", "New accounts are not being accepted right now.");
            row = await t.one("INSERT INTO users (email, google_sub, display_name, email_verified_at) VALUES ($1, $2, $3, now()) RETURNING *", [g.email, g.sub, cleanName(g.name)]);
            await services.analytics.safe(t, "user.registered", { userId: row.id, props: { via: "google" } });
          }
        }
        return row;
      });
      if (u.status === "suspended") throw new HttpError(403, "suspended", "This account is suspended.");
      await db.query("UPDATE users SET last_login_at = now() WHERE id = $1", [u.id]);
      const s = await startSession(u, ctx);
      await audit(db, { actorType: "user", actorId: u.id, action: "user.google_login", targetType: "user", targetId: u.id }, ctx);
      return { ok: true, user: publicUser(u), csrfToken: s.csrfToken };
    },

    async requestReset(b, ctx) {
      const rl = await hitAll(db, "ureset", ctx.ipHash || ctx.ip, [[5, 3600]]);
      if (!rl.ok) throw new HttpError(429, "rate_limited", "Too many requests. Try again later.", { retryAfter: rl.retryAfter });
      const email = normEmail(b.email);
      if (EMAIL_RE.test(email)) {
        const u = await db.maybeOne("SELECT id, email FROM users WHERE email = $1 AND status = 'active' AND password_hash IS NOT NULL", [email]);
        if (u) await db.tx(async (t) => { const tok = await issueToken(t, u.id, "reset_password", 60); await mail(t, u.id, u.email, "Reset your Moonlight password", `Reset your password: ${link("/premium/#reset=" + tok)}\n\nThis link works once and expires in 60 minutes. If you didn't ask for this, ignore it.`); });
      }
      return { ok: true, message: "If that address has an account, a reset email is on its way." };
    },

    async resetPassword(b, ctx) {
      const token = typeof b.token === "string" ? b.token : "", password = typeof b.password === "string" ? b.password : "";
      if (token.length < 20 || token.length > 100) throw badRequest("This link is not valid.");
      const policy = pw.checkPasswordPolicy(password); if (policy) throw badRequest(policy);
      const hash = await pw.hashPassword(password);
      const uid = await db.tx(async (t) => {
        const row = await t.maybeOne("UPDATE user_tokens SET used_at = now() WHERE token_hash = $1 AND purpose = 'reset_password' AND used_at IS NULL AND expires_at > now() RETURNING user_id", [sha256(token)]);
        if (!row) return null;
        await t.query("UPDATE users SET password_hash = $2, failed_login_count = 0, locked_until = NULL, email_verified_at = COALESCE(email_verified_at, now()), updated_at = now() WHERE id = $1 AND status = 'active'", [row.user_id, hash]);   // proving control of the inbox also verifies it
        await services.userSessions.revokeAll(row.user_id, "password_reset", t);
        await audit(t, { actorType: "user", actorId: row.user_id, action: "user.password_reset", targetType: "user", targetId: row.user_id }, ctx);
        return row.user_id;
      });
      if (!uid) throw badRequest("This link has expired or was already used.");
      return { ok: true };
    },

    async changePassword(user, b, ctx) {
      const u = await db.one("SELECT password_hash FROM users WHERE id = $1", [user.userId]);
      if (!u.password_hash || !(await pw.verifyPassword(u.password_hash, typeof b.currentPassword === "string" ? b.currentPassword : ""))) throw new HttpError(403, "invalid_credentials", "Your current password is incorrect.");
      const policy = pw.checkPasswordPolicy(b.newPassword); if (policy) throw badRequest(policy);
      const hash = await pw.hashPassword(b.newPassword);
      await db.tx(async (t) => {
        await t.query("UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1", [user.userId, hash]);
        await t.query("UPDATE user_sessions SET revoked_at = now(), revoked_reason = 'password_changed' WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL", [user.userId, user.id]);
        await audit(t, { actorType: "user", actorId: user.userId, action: "user.password_change", targetType: "user", targetId: user.userId }, ctx);
      });
      return { ok: true };
    },

    async deleteAccount(user, b, ctx) {
      const u = await db.one("SELECT password_hash, google_sub FROM users WHERE id = $1", [user.userId]);
      if (u.password_hash && !(await pw.verifyPassword(u.password_hash, typeof b.password === "string" ? b.password : ""))) throw new HttpError(403, "invalid_credentials", "Password is incorrect.");
      await services.premium.endForUser(user.userId, "user_left");
      await db.tx(async (t) => {
        await t.query(`UPDATE users SET status = 'deleted', email = 'deleted-' || id::text || '@deleted.invalid', password_hash = NULL, google_sub = NULL, display_name = '', updated_at = now() WHERE id = $1`, [user.userId]);
        await services.userSessions.revokeAll(user.userId, "account_deleted", t);
        await t.query("DELETE FROM user_tokens WHERE user_id = $1", [user.userId]);
        await t.query("DELETE FROM user_ad_credits WHERE user_id = $1", [user.userId]);
        await audit(t, { actorType: "user", actorId: user.userId, action: "user.delete", targetType: "user", targetId: user.userId }, ctx);
      });
      ctx.res.setHeader("Set-Cookie", services.userSessions.cookieClear());
      return { ok: true };
    },

    /* ------------------------------ admin side ------------------------------ */
    async adminList({ q, status, limit = 50, offset = 0 }) {
      limit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200); offset = Math.max(parseInt(offset, 10) || 0, 0);
      const where = [], args = [];
      if (q) { args.push("%" + String(q).toLowerCase().replace(/[\\%_]/g, (c) => "\\" + c) + "%"); where.push(`(u.email LIKE $${args.length} OR lower(u.display_name) LIKE $${args.length})`); }
      if (status && ["active", "suspended", "deleted"].includes(status)) { args.push(status); where.push(`u.status = $${args.length}`); }
      const w = where.length ? "WHERE " + where.join(" AND ") : "";
      const total = (await db.one(`SELECT count(*)::int AS n FROM users u ${w}`, args)).n;
      const rows = await db.rows(
        `SELECT u.*, (SELECT count(*)::int FROM reservations r WHERE r.user_id = u.id) AS reservations,
                (SELECT r.state FROM reservations r WHERE r.user_id = u.id AND r.state <> 'ended') AS open_state
           FROM users u ${w} ORDER BY u.created_at DESC LIMIT ${limit} OFFSET ${offset}`, args);
      return { total, users: rows.map((u) => ({ ...publicUser(u), reservations: u.reservations, openState: u.open_state, hasPassword: !!u.password_hash, hasGoogle: !!u.google_sub, lockedUntil: u.locked_until })) };
    },
    async adminDetail(id) {
      const u = await db.maybeOne("SELECT * FROM users WHERE id = $1", [id]); if (!u) return null;
      const sessions = await db.rows("SELECT id, created_at, last_seen_at, expires_at FROM user_sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY created_at DESC", [id]);
      const history = await db.rows("SELECT id, state, end_reason, enqueued_at, activated_at, ended_at, ads_verified FROM reservations WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20", [id]);
      const activity = await db.rows("SELECT at, action, outcome FROM audit_logs WHERE actor_type = 'user' AND actor_id = $1 ORDER BY id DESC LIMIT 30", [String(id)]);
      return { user: { ...publicUser(u), hasPassword: !!u.password_hash, hasGoogle: !!u.google_sub, suspendedReason: u.suspended_reason }, sessions, reservations: history, activity };
    },
    async adminSetStatus(id, status, reason, ctx) {
      if (!["active", "suspended"].includes(status)) throw badRequest("Status must be active or suspended.");
      const r = await db.maybeOne("UPDATE users SET status = $2, suspended_reason = $3, updated_at = now() WHERE id = $1 AND status IN ('active','suspended') RETURNING id", [id, status, status === "suspended" ? String(reason || "").slice(0, 200) : null]);
      if (!r) return false;
      if (status === "suspended") { await services.userSessions.revokeAll(id, "suspended"); await services.premium.endForUser(id, "user_suspended"); }
      await audit(db, { actorType: "admin", actorId: ctx.admin.id, action: "admin.user.status", targetType: "user", targetId: id, meta: { status, reason: reason || null } }, ctx);
      return true;
    },
    async adminVerify(id, ctx) {
      const r = await db.maybeOne("UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()), updated_at = now() WHERE id = $1 AND status = 'active' RETURNING id", [id]);
      if (r) await audit(db, { actorType: "admin", actorId: ctx.admin.id, action: "admin.user.verify", targetType: "user", targetId: id }, ctx);
      return !!r;
    },
    async adminRevokeSessions(id, ctx) {
      const n = await services.userSessions.revokeAll(id, "admin");
      await audit(db, { actorType: "admin", actorId: ctx.admin.id, action: "admin.user.revoke_sessions", targetType: "user", targetId: id, meta: { count: n } }, ctx);
      return n;
    },
  };
}
module.exports = { createUsers, EMAIL_RE };
