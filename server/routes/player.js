"use strict";
/* Player-facing API: accounts, premium queue/session, rewarded ads, public config.
   Every state-changing request from a signed-in player needs the session's CSRF token (header X-CSRF-Token) AND passes the
   same-origin check; there are no CORS headers, so other sites cannot call these from a browser. */
const { check, isUuid } = require("../http/validate");
const { notFound, HttpError } = require("../http/errors");
const { hitAll } = require("../services/ratelimit");
const sec = require("../http/security");

function register(route, services) {
  const { users, premium, ads, settings, config, ably, google, db } = services;
  const body = (ctx, n = 4096) => ctx.json(n);
  const sid = (ctx) => { if (!isUuid(ctx.params.id)) throw notFound(); return ctx.params.id.toLowerCase(); };

  route("GET", "/config", {}, async (ctx) => {
    const c = await settings.all();
    ctx.res.setHeader("Cache-Control", "public, max-age=15");
    return { libraryBackend: c["flags.library_backend"], premiumEnabled: c["flags.premium_enabled"], registrationOpen: c["users.registration_open"], googleClientId: config.google.clientIds[0] || null, realtime: ably.configured };
  });

  /* ---- accounts ---- */
  route("POST", "/auth/register", {}, async (ctx) => users.register(check(await body(ctx), { email: { type: "string", required: true, max: 254 }, password: { type: "string", required: true, max: 200, trim: false }, displayName: { type: "string", max: 60 } }), ctx));
  route("POST", "/auth/login", {}, async (ctx) => users.login(check(await body(ctx), { email: { type: "string", required: true, max: 254 }, password: { type: "string", required: true, max: 200, trim: false } }), ctx));
  route("POST", "/auth/google", {}, async (ctx) => users.googleLogin(check(await body(ctx, 8192), { idToken: { type: "string", required: true, max: 4096 } }), ctx));
  route("POST", "/auth/logout", { auth: "user" }, async (ctx) => { await services.userSessions.revoke(ctx.session.id, "logout"); ctx.res.setHeader("Set-Cookie", services.userSessions.cookieClear()); return { ok: true }; });
  route("GET", "/auth/me", { auth: "user" }, async (ctx) => ({ authenticated: true, user: { id: ctx.user.userId, email: ctx.user.email, displayName: ctx.user.displayName, verified: ctx.user.verified }, csrfToken: ctx.session.csrfToken }));
  route("POST", "/auth/verify-email", {}, async (ctx) => users.verifyEmail(check(await body(ctx), { token: { type: "string", required: true, max: 100 } }).token, ctx));
  route("POST", "/auth/resend-verification", { auth: "user" }, async (ctx) => users.resendVerification(ctx.user, ctx));
  route("POST", "/auth/forgot-password", {}, async (ctx) => users.requestReset(check(await body(ctx), { email: { type: "string", required: true, max: 254 } }), ctx));
  route("POST", "/auth/reset-password", {}, async (ctx) => users.resetPassword(check(await body(ctx), { token: { type: "string", required: true, max: 100 }, password: { type: "string", required: true, max: 200, trim: false } }), ctx));
  route("POST", "/auth/change-password", { auth: "user" }, async (ctx) => users.changePassword(ctx.user, check(await body(ctx), { currentPassword: { type: "string", required: true, max: 200, trim: false }, newPassword: { type: "string", required: true, max: 200, trim: false } }), ctx));
  route("POST", "/auth/delete-account", { auth: "user" }, async (ctx) => users.deleteAccount(ctx.user, check(await body(ctx), { password: { type: "string", max: 200, trim: false } }), ctx));

  /* ---- premium ---- */
  route("GET", "/premium/offerings", {}, async (ctx) => { const c = await settings.all(); ctx.res.setHeader("Cache-Control", "public, max-age=30"); return { enabled: c["flags.premium_enabled"], offerings: c["flags.premium_enabled"] ? await services.providers.listOfferings(true) : [] }; });
  route("GET", "/premium/status", { auth: "user" }, async (ctx) => premium.status(ctx.user));
  route("POST", "/premium/join", { auth: "user" }, async (ctx) => premium.join(ctx.user, ctx));
  route("POST", "/premium/accept", { auth: "user" }, async (ctx) => premium.accept(ctx.user, ctx));
  route("POST", "/premium/leave", { auth: "user" }, async (ctx) => premium.leave(ctx.user, ctx));
  route("POST", "/premium/heartbeat", { auth: "user" }, async (ctx) => premium.heartbeat(ctx.user));
  route("POST", "/premium/launch", { auth: "user" }, async (ctx) => premium.launch(ctx.user, ctx));
  route("POST", "/premium/verify-token", {}, async (ctx) => {
    const lim = await hitAll(db, "verify-token", ctx.ipHash || ctx.ip, [[60, 60]]);
    if (!lim.ok) throw new HttpError(429, "rate_limited", "Too many requests.", { retryAfter: lim.retryAfter });
    return premium.verifyToken(check(await body(ctx), { token: { type: "string", required: true, max: 100 } }).token);
  });
  route("GET", "/premium/realtime-token", { auth: "user" }, async (ctx) => {
    if (!ably.configured) throw new HttpError(503, "realtime_unavailable", "Realtime updates aren't configured; the page falls back to polling.");
    const ch = `mv-premium-${ctx.user.userId}`;
    return { tokenRequest: ably.tokenRequest(ctx.user.userId, { [ch]: ["subscribe"] }) };         // subscribe-only, own channel only
  });

  /* ---- rewarded ads ---- */
  route("POST", "/ads/request", { auth: "user" }, async (ctx) => ads.request(ctx.user, ctx));
  route("POST", "/ads/:id/start", { auth: "user" }, async (ctx) => ads.start(ctx.user, sid(ctx)));
  route("POST", "/ads/:id/fail", { auth: "user" }, async (ctx) => ads.fail(ctx.user, sid(ctx), check(await body(ctx), { reason: { type: "string", max: 60 } }).reason, ctx));
  route("POST", "/ads/:id/complete", { auth: "user" }, async (ctx) => ads.completeTest(ctx.user, sid(ctx), ctx));
  route("POST", "/ads/callback/:slug", {}, async (ctx) => {
    const lim = await hitAll(db, "ads-callback", ctx.ipHash || ctx.ip, [[120, 60]]);
    if (!lim.ok) throw new HttpError(429, "rate_limited", "Too many requests.", { retryAfter: lim.retryAfter });
    return ads.callback(ctx.params.slug, await body(ctx, 2048), ctx.req.headers["x-mv-signature"], ctx);
  });
}
module.exports = { register };
