"use strict";
/* Authenticated encryption for stored secrets (provider API keys, ad-callback secrets): AES-256-GCM.
   Layout: 0x01 | iv(12) | tag(16) | ciphertext. The key is derived from SECRETS_ENCRYPTION_KEY and never stored.
   A bound `aad` string (e.g. "provider:<id>") stops a sealed value being copied to another row and still opening. */
const crypto = require("crypto");

function createBox(key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error("cryptobox needs a 32-byte key");
  return {
    seal(plain, aad = "") {
      const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", key, iv);
      c.setAAD(Buffer.from(String(aad)));
      const ct = Buffer.concat([c.update(String(plain), "utf8"), c.final()]);
      return Buffer.concat([Buffer.from([1]), iv, c.getAuthTag(), ct]);
    },
    open(buf, aad = "") {
      if (!Buffer.isBuffer(buf) || buf.length < 30 || buf[0] !== 1) throw new Error("bad sealed value");
      const d = crypto.createDecipheriv("aes-256-gcm", key, buf.subarray(1, 13));
      d.setAAD(Buffer.from(String(aad))); d.setAuthTag(buf.subarray(13, 29));
      return Buffer.concat([d.update(buf.subarray(29)), d.final()]).toString("utf8");
    },
  };
}
module.exports = { createBox };
