"use strict";
/* Password hashing.

   Stored format is self-describing, so verification dispatches on the prefix and old hashes keep working:
     $argon2id$...            PHC string from @node-rs/argon2 (preferred; OWASP-recommended parameters)
     scrypt$N$r$p$salt$hash   strong scrypt fallback, used only if the argon2 native module cannot be loaded
     legacy-scrypt$salt$hash  the existing MV_ADMIN_PASSWORD_HASH format (salt:hash, scrypt N=16384 r=8 p=1), imported
                              unchanged so the CURRENT admin password keeps working; upgraded to argon2id on first login

   The plaintext password is never logged or stored. Verification never throws on malformed input: it returns false. */
const crypto = require("crypto");
const { promisify } = require("util");
const scryptAsync = promisify(crypto.scrypt);

let argon2 = null;
try { argon2 = require("@node-rs/argon2"); } catch (e) { argon2 = null; }

const ARGON = { memoryCost: 19456, timeCost: 2, parallelism: 1, outputLen: 32 };      // OWASP minimum for argon2id: 19 MiB, t=2, p=1
const SCRYPT = { N: 32768, r: 8, p: 1, keylen: 64 };
const MAX_PASSWORD_LEN = 200;
const MIN_PASSWORD_LEN = 12;

const argon2Available = () => !!argon2;

async function hashPassword(password) {
  if (typeof password !== "string" || !password || password.length > MAX_PASSWORD_LEN) throw new Error("invalid password");
  if (argon2) return argon2.hash(password, { algorithm: argon2.Algorithm.Argon2id, ...ARGON });
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 128 * SCRYPT.N * SCRYPT.r * 2 });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("hex")}$${key.toString("hex")}`;
}

const LEGACY_RE = /^([0-9a-f]{16,64}):([0-9a-f]{32,256})$/i;
/** Turn an existing MV_ADMIN_PASSWORD_HASH ("salt:hash") into the stored format, or null if it isn't one. */
function importLegacyHash(raw) {
  const m = LEGACY_RE.exec(String(raw || "").trim());
  return m ? `legacy-scrypt$${m[1].toLowerCase()}$${m[2].toLowerCase()}` : null;
}

function scryptEqual(derived, wantHex) {
  const want = Buffer.from(wantHex, "hex");
  return derived.length === want.length && crypto.timingSafeEqual(derived, want);
}

async function verifyPassword(stored, password) {
  if (typeof stored !== "string" || typeof password !== "string" || !password || password.length > MAX_PASSWORD_LEN) return false;
  try {
    if (stored.startsWith("$argon2id$")) return argon2 ? await argon2.verify(stored, password) : false;
    if (stored.startsWith("scrypt$")) {
      const [, N, r, p, saltHex, hashHex] = stored.split("$");
      const n = +N, rr = +r, pp = +p;
      if (!(n >= 16384 && n <= 1048576) || !(rr >= 1 && rr <= 32) || !(pp >= 1 && pp <= 4) || !/^[0-9a-f]+$/.test(saltHex || "") || !/^[0-9a-f]+$/.test(hashHex || "")) return false;
      const d = await scryptAsync(password, Buffer.from(saltHex, "hex"), hashHex.length / 2, { N: n, r: rr, p: pp, maxmem: 128 * n * rr * 2 });
      return scryptEqual(d, hashHex);
    }
    if (stored.startsWith("legacy-scrypt$")) {
      const [, saltHex, hashHex] = stored.split("$");
      if (!/^[0-9a-f]{16,64}$/.test(saltHex || "") || !/^[0-9a-f]{32,256}$/.test(hashHex || "")) return false;
      const d = await scryptAsync(password, Buffer.from(saltHex, "hex"), hashHex.length / 2);      // Node defaults N=16384 r=8 p=1, as api/_admin.js used
      return scryptEqual(d, hashHex);
    }
  } catch (e) { /* malformed stored value: treat as a failed match */ }
  return false;
}

/** True when a successful login should re-hash the password into the current preferred scheme. */
function needsRehash(stored) {
  if (argon2) return !String(stored).startsWith("$argon2id$") || !String(stored).includes(`m=${ARGON.memoryCost},t=${ARGON.timeCost},p=${ARGON.parallelism}`);
  return !String(stored).startsWith("scrypt$");
}

/** A real, valid hash of a throwaway string: lets login spend the same time whether or not the account exists. */
let dummyP = null;
const dummyHash = () => (dummyP = dummyP || hashPassword("not-a-real-password-" + crypto.randomBytes(8).toString("hex")));

function checkPasswordPolicy(password) {
  if (typeof password !== "string") return "Password must be a string.";
  if (password.length < MIN_PASSWORD_LEN) return `Use at least ${MIN_PASSWORD_LEN} characters.`;
  if (password.length > MAX_PASSWORD_LEN) return `Use at most ${MAX_PASSWORD_LEN} characters.`;
  return null;
}

module.exports = { hashPassword, verifyPassword, importLegacyHash, needsRehash, dummyHash, checkPasswordPolicy, argon2Available, MIN_PASSWORD_LEN, MAX_PASSWORD_LEN };
