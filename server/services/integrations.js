"use strict";
/* Outbound integrations, each behind a tiny injectable interface so tests can run against local stand-ins:
     ably   — realtime PINGS only (never the source of truth) + token requests for browser clients
     google — Google Sign-In ID-token verification (RS256 against Google's published keys)
     mailer — drains email_outbox through an HTTP mail relay, or leaves mail in the outbox (development)
   None of them can make a request succeed or fail: callers treat them as best-effort except google (sign-in). */
const crypto = require("crypto");

/* ---------------------------------------------------------------- Ably */
function createAbly({ config, fetchImpl = (typeof fetch === "function" ? fetch : null), log = console }) {
  const key = config.ably && config.ably.key;                  // "keyName:secret"
  const configured = !!(key && key.includes(":"));
  const [keyName, secret] = configured ? [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)] : [null, null];
  const restHost = (config.ably && config.ably.restHost) || "https://rest.ably.io";
  return {
    configured,
    /** Fire-and-forget. A failed ping only means the client falls back to polling. */
    publish(channel, name, data) {
      if (!configured) return Promise.resolve(false);
      return fetchImpl(`${restHost}/channels/${encodeURIComponent(channel)}/messages`, {
        method: "POST", signal: AbortSignal.timeout(4000),
        headers: { Authorization: "Basic " + Buffer.from(key).toString("base64"), "Content-Type": "application/json" },
        body: JSON.stringify({ name, data }),
      }).then((r) => r.ok).catch((e) => { try { log.error("[mv-ably] publish failed:", String(e.message).slice(0, 100)); } catch (x) { /* ignore */ } return false; });
    },
    /** Ably TokenRequest (HMAC-SHA256 over the documented field order). The browser exchanges it with Ably for a token; the key never leaves the server. */
    tokenRequest(clientId, capability, ttlMs = 3600000) {
      if (!configured) return null;
      const timestamp = Date.now(), nonce = crypto.randomBytes(12).toString("hex"), cap = JSON.stringify(capability);
      const text = [keyName, String(ttlMs), cap, clientId, String(timestamp), nonce].join("\n") + "\n";
      const mac = crypto.createHmac("sha256", secret).update(text).digest("base64");
      return { keyName, ttl: ttlMs, capability: cap, clientId, timestamp, nonce, mac };
    },
  };
}

/* ---------------------------------------------------------------- Google */
const GOOGLE_JWKS = "https://www.googleapis.com/oauth2/v3/certs";
function b64urlJson(s) { return JSON.parse(Buffer.from(s, "base64url").toString("utf8")); }

function createGoogle({ config, fetchImpl = (typeof fetch === "function" ? fetch : null), now = () => Date.now(), jwksUrl = GOOGLE_JWKS }) {
  const clientIds = (config.google && config.google.clientIds) || [];
  let cache = { at: 0, keys: null };
  async function keys() {
    if (cache.keys && now() - cache.at < 3600e3) return cache.keys;
    const r = await fetchImpl(jwksUrl, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error("jwks fetch failed");
    cache = { at: now(), keys: (await r.json()).keys || [] }; return cache.keys;
  }
  return {
    configured: clientIds.length > 0,
    /** Returns { sub, email, emailVerified, name } or throws Error("invalid_token"). */
    async verifyIdToken(token) {
      const bad = () => Object.assign(new Error("invalid_token"), { code: "invalid_token" });
      if (typeof token !== "string" || token.length > 4096 || token.split(".").length !== 3) throw bad();
      const [h, p, s] = token.split(".");
      let header, payload; try { header = b64urlJson(h); payload = b64urlJson(p); } catch (e) { throw bad(); }
      if (header.alg !== "RS256" || !header.kid) throw bad();                       // never accept "none" or HMAC-with-public-key tricks
      let jwk = (await keys()).find((k) => k.kid === header.kid);
      if (!jwk) { cache.at = 0; jwk = (await keys()).find((k) => k.kid === header.kid); }
      if (!jwk) throw bad();
      const ok = crypto.verify("RSA-SHA256", Buffer.from(`${h}.${p}`), crypto.createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(s, "base64url"));
      if (!ok) throw bad();
      const t = Math.floor(now() / 1000);
      if (!["accounts.google.com", "https://accounts.google.com"].includes(payload.iss)) throw bad();
      if (!clientIds.includes(payload.aud)) throw bad();
      if (typeof payload.exp !== "number" || payload.exp < t - 30 || (typeof payload.nbf === "number" && payload.nbf > t + 30)) throw bad();
      if (typeof payload.sub !== "string" || !payload.sub || typeof payload.email !== "string") throw bad();
      return { sub: payload.sub, email: payload.email.toLowerCase(), emailVerified: payload.email_verified === true || payload.email_verified === "true", name: String(payload.name || "").slice(0, 60) };
    },
  };
}

/* ---------------------------------------------------------------- Mail */
function createMailer({ config, db, fetchImpl = (typeof fetch === "function" ? fetch : null), log = console }) {
  const m = config.mail || {};
  return {
    mode: m.url ? "http" : "outbox",
    /** Send pending mail (called by maintenance). In "outbox" mode nothing leaves the server. */
    async drain(limit = 20) {
      if (!m.url) return { sent: 0, mode: "outbox" };
      const rows = await db.rows("SELECT id, to_email, subject, body FROM email_outbox WHERE status = 'pending' AND attempts < 5 ORDER BY id LIMIT $1", [limit]);
      let sent = 0;
      for (const r of rows) {
        try {
          const res = await fetchImpl(m.url, { method: "POST", signal: AbortSignal.timeout(8000), headers: { "Content-Type": "application/json", ...(m.token ? { Authorization: "Bearer " + m.token } : {}) }, body: JSON.stringify({ from: m.from, to: r.to_email, subject: r.subject, text: r.body }) });
          if (!res.ok) throw new Error("relay answered " + res.status);
          await db.query("UPDATE email_outbox SET status = 'sent', sent_at = now(), attempts = attempts + 1 WHERE id = $1", [r.id]); sent++;
        } catch (e) {
          await db.query("UPDATE email_outbox SET attempts = attempts + 1, last_error = $2, status = CASE WHEN attempts + 1 >= 5 THEN 'failed' ELSE status END WHERE id = $1", [r.id, String(e.message).slice(0, 200)]);
        }
      }
      return { sent, mode: "http" };
    },
  };
}

module.exports = { createAbly, createGoogle, createMailer };
