"use strict";
/* API v1 application: router + the one request pipeline every route goes through.

   Pipeline, in order (a request that fails a step never reaches the next):
     1. base security headers, request id          6. rate limit (database-backed, per IP)
     2. configuration present?  (else 503)         7. authentication  (admin session / cron secret)
     3. route lookup (404 / 405)                   8. CSRF token for state-changing admin requests
     4. same-origin check for state changes        9. handler
     5. JSON content-type for POST/PUT/PATCH      10. any error -> a safe JSON error (internals never leak)

   The app speaks plain Node (req, res), so the Vercel adapter and the standalone Node adapter share it unchanged. */
const crypto = require("crypto");
const { HttpError, unauthenticated, forbidden } = require("./http/errors");
const sec = require("./http/security");
const { createSettings } = require("./services/settings");
const { createInstallState } = require("./install-state");
const { createAdminSessions } = require("./auth/admin-session");
const { hitAll } = require("./services/ratelimit");
const { hmacHex, safeEqual } = require("./util/crypto");
const { createBox } = require("./util/cryptobox");
const { createUserSessions } = require("./auth/session-store");
const { createR2 } = require("./services/r2");
const { createAbly, createGoogle, createMailer } = require("./services/integrations");
const { createAnalytics } = require("./services/analytics");
const { createUsers } = require("./services/users");
const { createLibrary } = require("./services/library");
const { createPremium } = require("./services/premium");
const { createAds } = require("./services/ads");
const { createProviders } = require("./services/providers");

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const GENERAL_LIMIT = [[300, 60]];                 // per IP per minute, applied to every route before auth
const UNAVAILABLE_CODES = new Set(["ECONNREFUSED", "ETIMEDOUT", "ECONNRESET", "57P03", "53300", "08006", "08001", "08004", "08P01"]);

function compile(pattern) {
  const names = [];
  const re = new RegExp("^" + pattern.split("/").map((seg) => (seg.startsWith(":") ? (names.push(seg.slice(1)), "([^/]+)") : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/") + "/?$");
  return { re, names };
}

function createApp({ config, db, log = console, overrides = {} }) {
  const settings = createSettings(db);
  const installState = createInstallState(db);
  const sessions = createAdminSessions({ db, config, settings });
  // Integrations take an injectable `fetch` (tests use local stand-ins; production uses the platform fetch).
  const fx = overrides.fetch || (typeof fetch === "function" ? fetch : null);
  const services = { config, db, settings, installState, sessions, log };
  services.box = config.keys ? createBox(config.keys.secrets) : null;
  services.userSessions = createUserSessions({ db, config, settings });
  services.analytics = createAnalytics(db);
  services.r2 = overrides.r2 || createR2({ config, fetchImpl: fx });
  services.ably = overrides.ably || createAbly({ config, fetchImpl: fx, log });
  services.google = overrides.google || createGoogle({ config, fetchImpl: fx });
  services.mailer = overrides.mailer || createMailer({ config, db, fetchImpl: fx, log });
  services.users = createUsers(services);
  services.library = createLibrary(services);
  services.premium = createPremium(services);
  services.ads = createAds(services);
  services.providers = createProviders(services);
  const routes = [];

  function route(method, pattern, opts, handler) {
    const o = Object.assign({ auth: "none", limit: null }, opts || {});
    if (!["none", "admin", "cron", "user", "user?"].includes(o.auth)) throw new Error("bad auth mode for " + pattern);
    routes.push({ method, pattern, opts: o, handler, ...compile(pattern) });
  }
  for (const mod of ["health", "admin-auth", "admin-security", "admin-settings", "jobs", "library", "player", "admin-manage"]) require(`./routes/${mod}`).register(route, services);

  const ipHashOf = (ip) => (config.keys ? hmacHex(config.keys.ipHash, ip, 32) : null);

  async function handle(req, res) {
    const requestId = crypto.randomBytes(6).toString("hex");
    sec.applyBaseHeaders(res); res.setHeader("X-Request-Id", requestId);
    const method = String(req.method || "GET").toUpperCase();
    try {
      if (!config.ok) { log.error("[mv-v1] not configured; missing/invalid:", config.problems.join(", ")); throw new HttpError(503, "not_configured", "This service isn't available right now."); }
      let url; try { url = new URL(req.url || "/", "http://localhost"); } catch (e) { throw new HttpError(400, "bad_request", "Bad request URL."); }
      if (!url.pathname.startsWith(config.basePath)) throw new HttpError(404, "not_found", "Not found.");
      const rel = url.pathname.slice(config.basePath.length) || "/";

      if (method === "OPTIONS") { res.statusCode = 204; res.setHeader("Allow", "GET, POST, PUT, PATCH, DELETE"); return res.end(); }   // deliberately no CORS headers

      let match = null, pathMatched = false;
      for (const r of routes) {
        const m = r.re.exec(rel); if (!m) continue;
        pathMatched = true;
        if (r.method !== method && !(method === "HEAD" && r.method === "GET")) continue;
        const params = {}; r.names.forEach((n, i) => { try { params[n] = decodeURIComponent(m[i + 1]); } catch (e) { throw new HttpError(400, "bad_request", "Bad path."); } });
        match = { r, params }; break;
      }
      if (!match) {
        if (pathMatched) throw new HttpError(405, "method_not_allowed", "Method not allowed.");
        throw new HttpError(404, "not_found", "Not found.");
      }
      const { r, params } = match;
      for (const v of Object.values(params)) if (sec.hasNul(v)) throw new HttpError(400, "bad_request", "Bad path.");
      for (const [k, v] of url.searchParams) if (sec.hasNul(k) || sec.hasNul(v)) throw new HttpError(400, "bad_request", "Null characters are not allowed.");

      const ip = sec.clientIp(req, config.trustProxy);
      const ctx = {
        req, res, method, path: rel, params, requestId, ip, ipHash: ipHashOf(ip), userAgent: req.headers["user-agent"] || null,
        query: Object.fromEntries(url.searchParams), services, admin: null, session: null,
        json: (limit) => sec.readJson(req, limit),
        send: (status, obj, headers) => sec.sendJson(res, status, obj, headers),
      };

      const unsafe = UNSAFE.has(method);
      if (unsafe && r.opts.auth !== "cron" && !sec.originAllowed(req, config)) throw forbidden("origin", "This request isn't allowed from here.");
      if ((method === "POST" || method === "PUT" || method === "PATCH") && r.opts.auth !== "cron" && !/^application\/json\b/i.test(String(req.headers["content-type"] || ""))) throw new HttpError(415, "content_type", "Send JSON.");

      const lim = await hitAll(db, "api", ctx.ipHash || ip, GENERAL_LIMIT);
      if (!lim.ok) throw new HttpError(429, "rate_limited", "Too many requests. Wait a moment and try again.", { retryAfter: lim.retryAfter });

      if (r.opts.auth === "admin") {
        const st = await installState.check();
        if (!st.ok) throw new HttpError(503, "not_installed", "Admin features aren't available until installation is complete.");
        const s = await sessions.fromRequest(req.headers.cookie);
        if (!s) throw unauthenticated();
        ctx.session = s; ctx.admin = { id: s.adminId, email: s.email };
        if (unsafe && !safeEqual(req.headers["x-csrf-token"] || "", s.csrfToken)) throw forbidden("csrf", "Missing or invalid security token. Reload the page and try again.");
      } else if (r.opts.auth === "user" || r.opts.auth === "user?") {
        const us = await services.userSessions.fromRequest(req.headers.cookie);
        if (!us && r.opts.auth === "user") throw unauthenticated();
        if (us) {
          ctx.session = us; ctx.user = us;
          if (unsafe && r.opts.auth === "user" && !safeEqual(req.headers["x-csrf-token"] || "", us.csrfToken)) throw forbidden("csrf", "Missing or invalid security token. Reload the page and try again.");
        }
      } else if (r.opts.auth === "cron") {
        const given = String(req.headers.authorization || "");
        if (!config.cronSecret || !safeEqual(given, `Bearer ${config.cronSecret}`)) throw unauthenticated();
      }

      const out = await r.handler(ctx);
      if (out !== undefined && !res.writableEnded) sec.sendJson(res, 200, out);
      else if (!res.writableEnded && !res.headersSent) sec.sendJson(res, 204, {});
    } catch (e) {
      sendError(res, e, requestId);
    }
  }

  function sendError(res, e, requestId) {
    if (res.headersSent) { try { res.end(); } catch (x) { /* ignore */ } return; }
    if (e instanceof HttpError) {
      const extra = {}; if (e.status === 429 && e.details && e.details.retryAfter) extra["Retry-After"] = String(e.details.retryAfter);
      const body = { error: e.code, message: e.message, requestId };
      if (e.status === 422 && e.details) body.details = e.details;
      return sec.sendJson(res, e.status, body, extra);
    }
    const code = e && (e.code || (e.cause && e.cause.code));
    try { log.error("[mv-v1] error", requestId, String(code || ""), e && e.message ? String(e.message).slice(0, 200) : "error"); } catch (x) { /* ignore */ }
    if (code === "42P01" || code === "42703") return sec.sendJson(res, 503, { error: "not_installed", message: "The service isn't ready yet: its database has not been set up.", requestId }, { "Retry-After": "30" });   // un-migrated or mismatched schema: fail closed, not 500
    if (UNAVAILABLE_CODES.has(code)) return sec.sendJson(res, 503, { error: "unavailable", message: "The service is temporarily unavailable. Try again shortly.", requestId }, { "Retry-After": "5" });
    return sec.sendJson(res, 500, { error: "server_error", message: "Something went wrong. Try again.", requestId });
  }

  return { handle, routes, services, close: () => db.close() };
}

module.exports = { createApp };
