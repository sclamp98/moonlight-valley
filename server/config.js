"use strict";
/* Moonlight Valley API v1: configuration, read once from environment variables.

   Nothing here is Vercel-specific: every value comes from a plain environment variable, so the same code runs on any
   Node.js host. (`VERCEL` is only used as a *hint* for the default of MV_TRUST_PROXY.) The returned object never gets
   logged or sent to a client; `problems` lists missing/invalid variable NAMES only, never values. */
const { deriveKey } = require("./util/crypto");

const BASE_PATH = "/api/v1";

function parseBool(v, dflt) {
  if (v === undefined || v === null || String(v).trim() === "") return dflt;
  const s = String(v).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(s)) return true;
  if (["0", "false", "no", "off"].includes(s)) return false;
  return dflt;
}
function parseInt_(v, dflt, lo, hi) {
  const n = parseInt(String(v == null ? "" : v).trim(), 10);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : dflt;
}
function decodeMasterKey(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  let buf = null;
  if (/^[0-9a-fA-F]{64,}$/.test(s)) buf = Buffer.from(s, "hex");
  else if (/^[A-Za-z0-9+/_-]+=*$/.test(s)) buf = Buffer.from(s, /[-_]/.test(s) ? "base64url" : "base64");
  return buf && buf.length >= 32 ? buf : null;
}

function load(env = process.env) {
  const problems = [];
  const databaseUrl = String(env.DATABASE_URL || "").trim();
  if (!/^postgres(ql)?:\/\//i.test(databaseUrl)) problems.push("DATABASE_URL");
  const masterKey = decodeMasterKey(env.SECRETS_ENCRYPTION_KEY);
  if (!masterKey) problems.push("SECRETS_ENCRYPTION_KEY");
  const cronSecret = String(env.CRON_SECRET || "");
  if (cronSecret && (cronSecret.length < 16 || /[^\x21-\x7e]/.test(cronSecret))) problems.push("CRON_SECRET");

  const nodeEnv = String(env.NODE_ENV || (env.VERCEL ? "production" : "development"));
  const cookieSecure = parseBool(env.MV_COOKIE_SECURE, true);
  return Object.freeze({
    ok: problems.length === 0,
    problems,
    nodeEnv,
    isProduction: nodeEnv === "production",
    basePath: BASE_PATH,
    port: parseInt_(env.PORT, 8080, 1, 65535),
    databaseUrl,
    databaseUrlDirect: String(env.DATABASE_URL_DIRECT || "").trim() || databaseUrl,
    dbPoolMax: parseInt_(env.DB_POOL_MAX, 5, 1, 20),
    // Purpose-specific keys derived from the one master secret (never used directly).
    keys: masterKey ? Object.freeze({ ipHash: deriveKey(masterKey, "mv/ip-hash/v1"), secrets: deriveKey(masterKey, "mv/secrets/v1") }) : null,
    cronSecret,
    // Only believe X-Forwarded-* style headers when a trusted proxy sets them (Vercel does; a bare Node server does not).
    trustProxy: parseBool(env.MV_TRUST_PROXY, !!env.VERCEL),
    allowedOrigins: String(env.MV_ALLOWED_ORIGINS || "").split(",").map((x) => x.trim().toLowerCase().replace(/\/+$/, "")).filter(Boolean),
    cookieSecure,
    // The "__Host-" prefix makes browsers refuse a cookie that has a Domain, a non-"/" Path, or no Secure flag.
    adminCookieName: cookieSecure ? "__Host-mv_admin_sid" : "mv_admin_sid",
    userCookieName: cookieSecure ? "__Host-mv_user_sid" : "mv_user_sid",
    // Optional integrations. Each is inert until its variables are set; names are documented in docs/ENV.md.
    r2: Object.freeze({
      accountId: String(env.R2_ACCOUNT_ID || "").trim(), accessKeyId: String(env.R2_ACCESS_KEY_ID || "").trim(),
      secretAccessKey: String(env.R2_SECRET_ACCESS_KEY || "").trim(), bucket: String(env.R2_BUCKET || "").trim(),
      publicBaseUrl: String(env.R2_PUBLIC_BASE_URL || "").trim(), endpointHost: String(env.R2_ENDPOINT_HOST || "").trim(), endpointScheme: String(env.R2_ENDPOINT_SCHEME || "https").trim(),
    }),
    ably: Object.freeze({ key: String(env.ABLY_API_KEY || "").trim(), restHost: String(env.ABLY_REST_HOST || "").trim() || undefined }),
    google: Object.freeze({ clientIds: String(env.GOOGLE_CLIENT_ID || "").split(",").map((x) => x.trim()).filter(Boolean) }),
    mail: Object.freeze({ url: String(env.MV_MAIL_HTTP_URL || "").trim(), token: String(env.MV_MAIL_HTTP_TOKEN || "").trim(), from: String(env.MV_MAIL_FROM || "").trim() }),
    publicBaseUrl: String(env.MV_PUBLIC_BASE_URL || "").trim().replace(/\/+$/, ""),
    maintenanceIntervalSec: parseInt_(env.MV_MAINTENANCE_INTERVAL_SEC, 60, 5, 3600),
  });
}

module.exports = { load, BASE_PATH };
