"use strict";
/* Moonlight Valley — central movie-library storage (Vercel Node functions).

   One JSON document, one key, read-modify-write. There's exactly one writer in this whole feature (the single
   Admin, enforced in api/_admin.js), so a last-write-wins update is safe: two genuinely simultaneous admin saves
   from the SAME account are a near-impossible race, and even if it happened the worst case is one of two saves
   being overwritten (not data corruption) — the same trade-off api/_mv.js's rooms already make ("Design: no
   database" in README-MIGRATION.md; this file is the one place that changed that for the Library specifically).

   Backend: Upstash Redis's REST API (what "Vercel KV" provisions under the hood) — a single POST per call, the
   Redis command as a JSON array, Bearer-token auth. Two env vars, both set automatically by Vercel when you add
   the "Vercel KV" (or "Upstash Redis") integration to the project: KV_REST_API_URL, KV_REST_API_TOKEN.
   Honest limitation: this environment has no network access to a real Upstash/Vercel KV instance, so this exact
   HTTP call could not be exercised against the real service — only against the local stand-in (tools/dev_kv.js,
   used by tools/test_admin_library.py). It was written to match Upstash's documented REST command API
   (POST {KV_REST_API_URL}/ with body ["CMD", ...args], Authorization: Bearer {KV_REST_API_TOKEN}) — double-check
   that against Upstash's current docs if it doesn't work the first time you deploy (same caveat this project
   already gives for Ably's pricing/limits in README-MIGRATION.md).

   Live-update ping: after any admin write, a tiny {v: version} message is published to the ABLY channel
   "mv:library" using the server's own full ABLY_API_KEY (Basic auth, Ably's REST API — never sent to a browser).
   Clients hold a SUBSCRIBE-ONLY token for that channel (api/library-token.js) and refetch /api/library-list when
   they see a newer version — they never trust the push's own payload as library data, only as a "go re-fetch"
   signal, so a forged/garbled push can at worst cause an extra harmless re-fetch. If Ably isn't configured the
   push is skipped; the library still works, just without the "live, no refresh" part. */
const LIB_KEY = "mv:library:v1";

function kvConfig() {
  const url = String(process.env.KV_REST_API_URL || "").replace(/\/+$/, "");
  const token = process.env.KV_REST_API_TOKEN || "";
  return url && token ? { url, token } : null;
}
function configured() { return !!kvConfig(); }

async function kvCall(cmd) {
  const cfg = kvConfig(); if (!cfg) throw new Error("not_configured");
  let r;
  try { r = await fetch(cfg.url, { method: "POST", headers: { Authorization: "Bearer " + cfg.token, "Content-Type": "application/json" }, body: JSON.stringify(cmd) }); }
  catch (e) { throw new Error("kv_network"); }
  if (!r.ok) throw new Error("kv_http_" + r.status);
  let j; try { j = await r.json(); } catch (e) { throw new Error("kv_bad_response"); }
  if (j && j.error) throw new Error("kv_error");
  return j ? j.result : null;
}

async function getLibrary() {
  const raw = await kvCall(["GET", LIB_KEY]);
  if (!raw) return { version: 0, movies: [] };
  try {
    const j = JSON.parse(raw);
    return { version: Number.isInteger(j.version) ? j.version : 0, movies: Array.isArray(j.movies) ? j.movies : [] };
  } catch (e) { return { version: 0, movies: [] }; }
}
async function saveLibrary(lib) { await kvCall(["SET", LIB_KEY, JSON.stringify(lib)]); return true; }

/* ---------- Ably REST publish (server key only — never reaches the browser) ---------- */
const ABLY_REST_BASE = (process.env.ABLY_REST_BASE || "https://rest.ably.io").replace(/\/+$/, "");
async function pingLibraryChange(version) {
  const ably = process.env.ABLY_API_KEY || "";
  if (!ably || ably.indexOf(":") < 1) return false;                 // Ably not configured: the push is skipped, not fatal
  try {
    const auth = Buffer.from(ably).toString("base64");
    const r = await fetch(`${ABLY_REST_BASE}/channels/${encodeURIComponent("mv:library")}/messages`, {
      method: "POST", headers: { Authorization: "Basic " + auth, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "lib", data: JSON.stringify({ v: version }) }),
    });
    return r.ok;
  } catch (e) { return false; }                                     // best-effort: clients still catch up next time they open the library
}

module.exports = { configured, getLibrary, saveLibrary, pingLibraryChange, LIB_KEY };
