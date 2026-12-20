"use strict";
/* Small crypto helpers shared by the server. Node built-ins only. */
const crypto = require("crypto");

const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");
const sha256 = (data) => crypto.createHash("sha256").update(data).digest();

/** Constant-time string comparison (length differences are not secret here). */
function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Derive a purpose-specific 32-byte key from the master key (HKDF-SHA256), so one secret never serves two jobs. */
function deriveKey(master, info) {
  return Buffer.from(crypto.hkdfSync("sha256", master, Buffer.alloc(0), String(info), 32));
}

const hmacHex = (key, data, len = 32) => crypto.createHmac("sha256", key).update(String(data)).digest("hex").slice(0, len);

module.exports = { randomToken, sha256, safeEqual, deriveKey, hmacHex };
