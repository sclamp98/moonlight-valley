"use strict";
/* The game <-> v1 bridge (cinema/library_v1.js). Loads the REAL cinema/core.js and cinema/library_v1.js in a sandbox with a fetch
   that talks to the REAL v1 server on REAL PostgreSQL. Proves: (1) dormant by default (zero requests), (2) both switches are required,
   (3) every record it produces passes the game's own strict validator, (4) failure falls back to the legacy path, (5) the legacy
   hook in admin_library.js is the only change and is guarded. */
const test = require("node:test"); const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), vm = require("vm");
const { startPostgres } = require("./lib/pg-harness"); const { bootApp, adminClient } = require("./lib/app-harness"); const { createMockR2 } = require("./lib/mock-r2");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const ROOT = path.join(__dirname, "..");
let pg, t, a, r2;
test.before(async () => { pg = await startPostgres(); r2 = await createMockR2(); t = await bootApp(await pg.createDatabase("bridge"), { envExtra: r2.env }); a = await adminClient(t.base); });
test.after(async () => { if (t) await t.close(); if (r2) await r2.close(); if (pg) await pg.stop(); });

function sandbox(config, fetchImpl) {
  const calls = []; const window = { CINEMA_CONFIG: config }; const ctx = vm.createContext({ window, console, fetch: async (u, o) => { calls.push(u); return fetchImpl(u, o); }, Date, URL, TextEncoder, setTimeout, clearTimeout, localStorage: { getItem() { return null; }, setItem() {} }, document: { createElement: () => ({}) } });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "cinema/core.js"), "utf8"), ctx); vm.runInContext(fs.readFileSync(path.join(ROOT, "cinema/library_v1.js"), "utf8"), ctx);
  return { calls, bridge: vm.runInContext("CinemaLibraryV1", ctx), core: vm.runInContext("CinemaCore", ctx) };
}
const real = (u, o) => fetch(t.base + u, o);

test("dormant by default: with the config switch off the bridge makes NO network request", async () => {
  for (const cfg of [{}, { v1Library: false }, { v1Library: "true" }]) { const s = sandbox(cfg, real); assert.equal(await s.bridge.fetchIfEnabled(), null); assert.deepEqual([...s.calls], []); }
});

test("both switches are required: config on but server flag 'legacy' still returns null (after one config request)", async () => {
  const s = sandbox({ v1Library: true }, real); assert.equal(await s.bridge.fetchIfEnabled(), null); assert.deepEqual([...s.calls], ["/api/v1/config"]);
});

test("both on: published movies arrive in the legacy shape and pass the game's own strict validator; drafts never appear", async () => {
  const g = (await a.post("/api/v1/admin/genres", { name: "Sci-Fi" })).json.genre;
  const mk = async (title, sourceType, sourceRef, publish) => { const id = (await a.post("/api/v1/admin/movies", { title, sourceType, sourceRef, year: 2001, runtimeMin: 100, description: "d", genreIds: [g.id] })).json.id; if (publish) { const up = (await a.post("/api/v1/admin/assets/upload-url", { kind: "poster", contentType: "image/png", size: PNG.length })).json; assert.equal((await fetch(up.url, { method: "PUT", headers: up.headers, body: PNG })).status, 200); assert.equal((await a.post(`/api/v1/admin/assets/${up.assetId}/confirm`, {})).status, 200); assert.equal((await a.put(`/api/v1/admin/movies/${id}/poster`, { assetId: up.assetId })).status, 200); const v = (await a.get(`/api/v1/admin/movies/${id}`)).json.movie.version; const pr = await a.post(`/api/v1/admin/movies/${id}/status`, { status: "published", version: v }); assert.equal(pr.status, 200, pr.text); } return id; };
  await mk("Drive Film", "gdrive", "1AbCdEfGhIjKlMnOpQrStUvWxYz0123", true); await mk("YT Film", "youtube", "dQw4w9WgXcQ", true); await mk("Direct Film", "direct", "https://example.com/a.mp4", true); await mk("Hidden Draft", "youtube", "aaaaaaaaaaa", false);
  await a.post("/api/v1/admin/settings", {}).catch(() => {}); assert.equal((await a.put("/api/v1/admin/settings", { values: { "flags.library_backend": "v1" } })).status, 200);
  const s = sandbox({ v1Library: true }, real); const r = await s.bridge.fetchIfEnabled();
  assert.deepEqual([...s.calls], ["/api/v1/config", "/api/v1/library"]); assert.equal(r.movies.length, 3); assert.deepEqual([...r.categories], ["Sci-Fi"]);
  assert.ok(!r.movies.some((m) => m.title === "Hidden Draft"));
  for (const m of r.movies) { const v = s.core.validateAdminMovie(m); assert.ok(v, "the game's validator accepts " + m.title); assert.equal(v.provider, m.provider); assert.equal(v.videoId, m.videoId); }
});

test("failure paths fall back (null) instead of breaking the game: server error, bad JSON, unusable data", async () => {
  const mkres = (status, body) => ({ ok: status < 400, status, json: async () => body });
  assert.equal(await sandbox({ v1Library: true }, async () => mkres(500, {})).bridge.fetchIfEnabled(), null);
  assert.equal(await sandbox({ v1Library: true }, async () => { throw new Error("offline"); }).bridge.fetchIfEnabled(), null);
  const bad = async (u) => (u.endsWith("/config") ? mkres(200, { libraryBackend: "v1" }) : mkres(200, { genres: [], movies: [{ id: "x", title: "T", source: { type: "gdrive", ref: "short" } }, { id: "y", title: "<>", source: { type: "javascript", ref: "alert(1)" } }] }));
  assert.equal(await sandbox({ v1Library: true }, bad).bridge.fetchIfEnabled(), null, "data that is present but unusable must not blank the library");
});

test("the legacy hook is one guarded line, and the new script is loaded before it", async () => {
  const al = fs.readFileSync(path.join(ROOT, "cinema/admin_library.js"), "utf8"); assert.equal((al.match(/CinemaLibraryV1/g) || []).length, 2, "one typeof guard and one call, on a single line");
  assert.match(al, /typeof CinemaLibraryV1 !== "undefined"\) && await CinemaLibraryV1\.fetchIfEnabled\(\)\) \|\| await api\("library-list"/);
  const idx = fs.readFileSync(path.join(ROOT, "index.html"), "utf8"); assert.ok(idx.indexOf("cinema/library_v1.js") > 0 && idx.indexOf("cinema/library_v1.js") < idx.indexOf("cinema/admin_library.js"));
  const cfg = fs.readFileSync(path.join(ROOT, "cinema/config.js"), "utf8"); assert.ok(!/v1Library/.test(cfg.replace(/\/\*[\s\S]*?\*\//, "")), "config.js does not enable the bridge");
});
