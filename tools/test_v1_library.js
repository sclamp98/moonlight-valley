"use strict";
/* Movie library + R2 assets. Real PostgreSQL, real HTTP. R2 is a LOCAL STAND-IN that verifies SigV4 signatures (see tools/lib/mock-r2.js);
   the signer itself is also checked against AWS's published test vector. NOT tested against a live R2 bucket. */
const test = require("node:test");
const assert = require("node:assert/strict");
const { startPostgres } = require("./lib/pg-harness");
const { bootApp, adminClient, client } = require("./lib/app-harness");
const { createMockR2 } = require("./lib/mock-r2");
const { presignUrl } = require("../server/services/r2");
const { sniffOk, normalizeSource } = require("../server/services/library");

let pg; test.before(async () => { pg = await startPostgres(); }); test.after(async () => { if (pg) await pg.stop(); });
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 2)]);
const VTT = Buffer.from("WEBVTT\n\n00:00.000 --> 00:02.000\nHello\n");
const DRIVE_ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz012345";

async function setup() {
  const r2 = await createMockR2(); const url = await pg.createDatabase("lib");
  const t = await bootApp(url, { envExtra: r2.env }); const a = await adminClient(t.base);
  t.r2 = r2; t.a = a; const close = t.close; t.close = async () => { await close(); await r2.close(); };
  return t;
}
async function upload(t, kind, contentType, bytes, { putType } = {}) {
  const r = await t.a.post("/api/v1/admin/assets/upload-url", { kind, contentType, size: bytes.length, filename: "x.bin" });
  if (r.status !== 200) return { r };
  const put = await fetch(r.json.url, { method: "PUT", headers: { "Content-Type": putType || contentType }, body: bytes });
  return { r, put, assetId: r.json.assetId };
}
async function newMovie(t, extra = {}) {
  const r = await t.a.post("/api/v1/admin/movies", { title: "Night Train", sourceType: "gdrive", sourceRef: DRIVE_ID, ...extra });
  assert.equal(r.status, 200, r.text); return r.json.id;
}

test("SigV4 presigner reproduces AWS's published example signature", () => {
  const url = presignUrl({ method: "GET", host: "examplebucket.s3.amazonaws.com", path: "/test.txt", expires: 86400, accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1", date: new Date("2013-05-24T00:00:00Z") });
  assert.equal(new URL(url).searchParams.get("X-Amz-Signature"), "aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404");
});

test("source normalisation and content sniffing", () => {
  assert.equal(normalizeSource("gdrive", `https://drive.google.com/file/d/${DRIVE_ID}/view?usp=sharing`), DRIVE_ID);
  assert.equal(normalizeSource("youtube", "https://youtu.be/dQw4w9WgXcQ"), "dQw4w9WgXcQ");
  assert.equal(normalizeSource("youtube", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5"), "dQw4w9WgXcQ");
  for (const [type, ref] of [["gdrive", "short"], ["youtube", "nope"], ["direct", "http://x.com/a.mp4"], ["direct", "https://user:pw@x.com/a.mp4"], ["direct", "javascript:alert(1)"], ["ftp", "x"]]) assert.throws(() => normalizeSource(type, ref), `${type} ${ref}`);
  assert.equal(sniffOk("image/png", PNG), true); assert.equal(sniffOk("image/png", JPG), false); assert.equal(sniffOk("image/jpeg", JPG), true);
  assert.equal(sniffOk("image/png", Buffer.from("<svg xmlns=...>")), false); assert.equal(sniffOk("text/vtt", VTT), true); assert.equal(sniffOk("text/vtt", Buffer.from("<html>")), false);
  assert.equal(sniffOk("application/x-subrip", Buffer.from("1\n00:00:01,000 --> 00:00:02,000\nHi")), true);
});

test("full flow: genre, movie, presigned poster upload, confirm, attach, publish, public catalog", async () => {
  const t = await setup(); const a = t.a;
  const g = await a.post("/api/v1/admin/genres", { name: "Sci-Fi" }); assert.equal(g.status, 200); assert.equal(g.json.genre.slug, "sci-fi");
  assert.equal((await a.post("/api/v1/admin/genres", { name: "sci-fi" })).status, 409, "genre names are unique, case-insensitively");
  const id = await newMovie(t, { genreIds: [g.json.genre.id], year: 1999, runtimeMin: 120, description: "A train." });

  assert.equal((await client(t.base).get("/api/v1/library")).json.movies.length, 0, "drafts are invisible to players");
  const m0 = (await a.get("/api/v1/admin/movies/" + id)).json.movie;
  assert.equal((await a.post(`/api/v1/admin/movies/${id}/status`, { status: "published", version: m0.version })).status, 422, "cannot publish without a poster");

  const up = await upload(t, "poster", "image/png", PNG);
  assert.equal(up.r.status, 200); assert.equal(up.put.status, 200, "the browser can PUT straight to the presigned URL");
  assert.ok(!up.r.text.includes("test-secret-key"), "the secret key never reaches the client");
  assert.match(up.r.json.url, /X-Amz-Signature=/); assert.ok(up.r.json.expiresInSec <= 300);
  const conf = await a.post(`/api/v1/admin/assets/${up.assetId}/confirm`, {}); assert.equal(conf.status, 200); assert.equal(conf.json.size, PNG.length);
  assert.equal((await a.post(`/api/v1/admin/assets/${up.assetId}/confirm`, {})).status, 200, "confirm is idempotent");
  const att = await a.put(`/api/v1/admin/movies/${id}/poster`, { assetId: up.assetId }); assert.equal(att.status, 200); assert.ok(att.json.movie.posterUrl);

  const m1 = att.json.movie;
  assert.equal((await a.post(`/api/v1/admin/movies/${id}/status`, { status: "published", version: m0.version })).status, 409, "stale version is refused");
  assert.equal((await a.post(`/api/v1/admin/movies/${id}/status`, { status: "published", version: m1.version })).status, 200);
  const cat = await client(t.base).get("/api/v1/library");
  assert.equal(cat.status, 200); assert.match(cat.headers.get("cache-control"), /public/);
  const mv = cat.json.movies[0];
  assert.equal(mv.title, "Night Train"); assert.deepEqual(mv.genres, ["sci-fi"]); assert.deepEqual(mv.source, { type: "gdrive", ref: DRIVE_ID });
  assert.ok(!("version" in mv) && !("status" in mv) && !("posterAssetId" in mv), "public shape exposes no admin fields");
  const img = await fetch(mv.posterUrl); assert.equal(img.status, 200); assert.deepEqual(Buffer.from(await img.arrayBuffer()), PNG, "poster is readable through its presigned GET");
  assert.equal((await a.del(`/api/v1/admin/movies/${id}`)).status, 409, "a published movie cannot be deleted directly");
  await a.post(`/api/v1/admin/movies/${id}/status`, { status: "archived", version: (await a.get("/api/v1/admin/movies/" + id)).json.movie.version });
  assert.equal((await client(t.base).get("/api/v1/library")).json.movies.length, 0, "archived disappears");
  assert.equal((await a.del(`/api/v1/admin/movies/${id}`)).status, 200);
  assert.equal((await a.del("/api/v1/admin/genres/" + g.json.genre.id)).status, 200, "genre is free once no movie uses it");
  await t.close();
});

test("upload security: types, sizes, tampering, wrong content-type, fake bytes, unfinished uploads", async () => {
  const t = await setup(); const a = t.a;
  assert.equal((await a.post("/api/v1/admin/assets/upload-url", { kind: "poster", contentType: "image/svg+xml", size: 100 })).status, 422, "SVG (script-capable) is never accepted");
  assert.equal((await a.post("/api/v1/admin/assets/upload-url", { kind: "poster", contentType: "text/html", size: 100 })).status, 422);
  assert.equal((await a.post("/api/v1/admin/assets/upload-url", { kind: "subtitle", contentType: "image/png", size: 100 })).status, 422, "type must fit the kind");
  assert.equal((await a.post("/api/v1/admin/assets/upload-url", { kind: "poster", contentType: "image/png", size: 6 * 1024 * 1024 })).status, 422, "declared size over the limit");
  assert.equal((await a.post("/api/v1/admin/assets/upload-url", { kind: "poster", contentType: "image/png", size: "5" })).status, 422);
  assert.equal((await client(t.base).post("/api/v1/admin/assets/upload-url", { kind: "poster" })).status, 401, "admin only");

  const ok = await upload(t, "poster", "image/png", PNG);
  const tampered = ok.r.json.url.replace("/posters/", "/posters/x");
  assert.equal((await fetch(tampered, { method: "PUT", headers: { "Content-Type": "image/png" }, body: PNG })).status, 403, "a URL is bound to its exact key");
  assert.equal((await fetch(ok.r.json.url, { method: "GET" })).status, 403, "a PUT URL cannot be used for GET");
  const wrongType = await upload(t, "poster", "image/png", PNG, { putType: "text/html" });
  assert.equal(wrongType.put.status, 403, "the signed Content-Type cannot be swapped");

  const fake = await upload(t, "poster", "image/png", Buffer.from("<script>alert(1)</script>"));
  assert.equal(fake.put.status, 200);
  const rej = await t.a.post(`/api/v1/admin/assets/${fake.assetId}/confirm`, {});
  assert.equal(rej.status, 422); assert.equal(rej.json.error, "upload_rejected");
  assert.equal([...t.r2.objects.keys()].some((k) => k.includes(fake.assetId)), false, "rejected bytes are removed from storage");
  assert.equal((await t.db.one("SELECT status FROM assets WHERE id = $1", [fake.assetId])).status, "deleted");
  assert.equal((await a.post(`/api/v1/admin/assets/${fake.assetId}/confirm`, {})).status, 404);

  const never = await a.post("/api/v1/admin/assets/upload-url", { kind: "poster", contentType: "image/png", size: 10 });
  assert.equal((await a.post(`/api/v1/admin/assets/${never.json.assetId}/confirm`, {})).status, 409, "confirm before the bytes arrive");
  const big = await upload(t, "poster", "image/png", Buffer.concat([PNG, Buffer.alloc(300 * 1024)]));   // declared size matches, then exceed after limit lowered
  await a.put("/api/v1/admin/settings", { values: { "library.poster_max_kb": 64 } });
  await t.db.query("UPDATE assets SET max_bytes = 65536 WHERE id = $1", [big.assetId]);
  assert.equal((await a.post(`/api/v1/admin/assets/${big.assetId}/confirm`, {})).status, 422, "actual size is checked after upload, not only the declared size");

  // a confirmed poster is not accepted as a banner or subtitle (composite FK + service check)
  const p = await upload(t, "poster", "image/jpeg", JPG); await a.post(`/api/v1/admin/assets/${p.assetId}/confirm`, {});
  const mid = await newMovie(t);
  assert.equal((await a.put(`/api/v1/admin/movies/${mid}/banner`, { assetId: p.assetId })).status, 422);
  assert.equal((await a.post(`/api/v1/admin/movies/${mid}/subtitles`, { assetId: p.assetId, lang: "en", label: "English" })).status, 422);
  await assert.rejects(t.db.query("UPDATE movies SET banner_asset_id = $1 WHERE id = $2", [p.assetId, mid]), /foreign key/i, "the database itself refuses a wrong-kind asset");

  // sweep: expired pending uploads are removed
  await t.db.query("UPDATE assets SET upload_expires_at = now() - interval '1 hour' WHERE id = $1", [never.json.assetId]);
  const sw = await t.app.services.library.sweepAssets(); assert.ok(sw.removed >= 1);
  assert.equal((await t.db.one("SELECT status FROM assets WHERE id = $1", [never.json.assetId])).status, "deleted");
  await t.close();
});

test("movies: validation, optimistic concurrency, slugs, subtitles, genres", async () => {
  const t = await setup(); const a = t.a;
  const bad = [{ title: "", sourceType: "gdrive", sourceRef: DRIVE_ID }, { title: "x", sourceType: "gdrive", sourceRef: "short" }, { title: "x", sourceType: "direct", sourceRef: "http://insecure.com/a.mp4" }, { title: "x", sourceType: "vimeo", sourceRef: "1" },
    { title: "x", sourceType: "gdrive", sourceRef: DRIVE_ID, year: 1700 }, { title: "x", sourceType: "gdrive", sourceRef: DRIVE_ID, year: "1999" }, { title: "x".repeat(300), sourceType: "gdrive", sourceRef: DRIVE_ID }, { title: "x", sourceType: "gdrive", sourceRef: DRIVE_ID, genreIds: [99999] }];
  for (const b of bad) assert.equal((await a.post("/api/v1/admin/movies", b)).status, 422, JSON.stringify(b).slice(0, 60));
  const id1 = await newMovie(t, { title: "Same Title" }), id2 = await newMovie(t, { title: "Same Title" });
  const m1 = (await a.get("/api/v1/admin/movies/" + id1)).json.movie, m2 = (await a.get("/api/v1/admin/movies/" + id2)).json.movie;
  assert.notEqual(m1.slug, m2.slug, "slugs are made unique");
  const upd = await a.put("/api/v1/admin/movies/" + id1, { version: m1.version, title: "Renamed", sourceRef: `https://drive.google.com/file/d/${DRIVE_ID}/view` });
  assert.equal(upd.status, 200); assert.equal(upd.json.movie.title, "Renamed"); assert.equal(upd.json.movie.version, m1.version + 1); assert.equal(upd.json.movie.source.ref, DRIVE_ID);
  assert.equal((await a.put("/api/v1/admin/movies/" + id1, { version: m1.version, title: "Lost update" })).status, 409, "second writer with the old version loses");
  assert.equal((await a.put("/api/v1/admin/movies/" + id1, { title: "no version" })).status, 422);
  assert.equal((await a.get("/api/v1/admin/movies/not-a-uuid")).status, 404);
  assert.equal((await a.get("/api/v1/admin/movies/00000000-0000-4000-8000-000000000000")).status, 404);
  // concurrent edits with the same version: exactly one wins
  const cur = (await a.get("/api/v1/admin/movies/" + id2)).json.movie;
  const rs = await Promise.all([1, 2, 3, 4].map((i) => a.put("/api/v1/admin/movies/" + id2, { version: cur.version, title: "Racer " + i })));
  assert.equal(rs.filter((r) => r.status === 200).length, 1); assert.equal(rs.filter((r) => r.status === 409).length, 3);

  const list = await a.get("/api/v1/admin/movies?q=renam&status=draft"); assert.equal(list.json.total, 1);
  assert.equal((await a.get("/api/v1/admin/movies?q=%25")).json.total, 0, "LIKE wildcards in search are escaped");
  assert.equal((await a.get("/api/v1/admin/movies?genre=' OR 1=1--")).json.total, 2, "a malformed filter is ignored, never executed as SQL");

  const sub = await upload(t, "subtitle", "text/vtt", VTT); await a.post(`/api/v1/admin/assets/${sub.assetId}/confirm`, {});
  const add = await a.post(`/api/v1/admin/movies/${id1}/subtitles`, { assetId: sub.assetId, lang: "en", label: "English", isDefault: true }); assert.equal(add.status, 200); assert.equal(add.json.movie.subtitles.length, 1);
  const sub2 = await upload(t, "subtitle", "text/vtt", VTT); await a.post(`/api/v1/admin/assets/${sub2.assetId}/confirm`, {});
  assert.equal((await a.post(`/api/v1/admin/movies/${id1}/subtitles`, { assetId: sub2.assetId, lang: "en", label: "Dup" })).status, 409, "one subtitle per language");
  assert.equal((await a.post(`/api/v1/admin/movies/${id1}/subtitles`, { assetId: sub.assetId, lang: "fr", label: "Reuse" })).status, 409, "a file belongs to one subtitle");
  assert.equal((await a.post(`/api/v1/admin/movies/${id1}/subtitles`, { assetId: sub2.assetId, lang: "xx_bad", label: "Bad" })).status, 422);
  assert.equal((await a.post(`/api/v1/admin/movies/${id1}/subtitles`, { assetId: sub2.assetId, lang: "fr", label: "Français", isDefault: true })).status, 200);
  const m = (await a.get("/api/v1/admin/movies/" + id1)).json.movie; assert.equal(m.subtitles.filter((s) => s.isDefault).length, 1, "only one default subtitle");
  assert.equal((await a.del(`/api/v1/admin/movies/${id1}/subtitles/${m.subtitles[0].id}`)).status, 200);
  await t.close();
});

test("public endpoints: events allowlist and rate limit; library needs no login; nothing admin leaks", async () => {
  const t = await setup(); const c = client(t.base); const id = await newMovie(t);
  assert.equal((await c.post("/api/v1/events", { type: "library.play", movie: id })).status, 200);
  assert.equal((await c.post("/api/v1/events", { type: "admin.hack" })).status, 400);
  assert.equal((await c.post("/api/v1/events", { type: "library.play", movie: "nope" })).status, 422);
  assert.equal((await t.db.one("SELECT count(*)::int AS n FROM analytics_events WHERE type = 'library.play'")).n, 1);
  let last; for (let i = 0; i < 65; i++) last = await c.post("/api/v1/events", { type: "library.view" }); assert.equal(last.status, 429);
  const cfg = await client(t.base).get("/api/v1/config"); assert.equal(cfg.json.libraryBackend, "legacy", "the game flag defaults to the existing behaviour");
  await t.close();
});
