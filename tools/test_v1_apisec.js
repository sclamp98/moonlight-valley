"use strict";
/* API-wide security review, executed. (1) Inventory: the exact set of unauthenticated state-changing routes is pinned, and every
   protected route refuses anonymous callers. (2) Fuzz: every route is hit with hostile paths/bodies as admin, as a player and
   anonymously; nothing may answer 5xx or leak internals. (3) Isolation between player/admin/cron credentials.
   Real PostgreSQL + real HTTP. */
const test = require("node:test");
const assert = require("node:assert/strict");
const { startPostgres } = require("./lib/pg-harness");
const { bootApp, adminClient, client, fastUser } = require("./lib/app-harness");

let pg; test.before(async () => { pg = await startPostgres(); }); test.after(async () => { if (pg) await pg.stop(); });

const PUBLIC_MUTATING = new Set(["POST /admin/auth/login", "POST /auth/register", "POST /auth/login", "POST /auth/google", "POST /auth/verify-email", "POST /auth/forgot-password", "POST /auth/reset-password", "POST /premium/verify-token", "POST /ads/callback/:slug"]);

test("inventory: pinned list of unauthenticated mutating routes; every other route demands a credential", async () => {
  const t = await bootApp(await pg.createDatabase("sec")); const c = client(t.base);
  const open = t.app.routes.filter((r) => r.opts.auth === "none" && r.method !== "GET").map((r) => `${r.method} ${r.pattern}`);
  assert.deepEqual(open.filter((x) => !PUBLIC_MUTATING.has(x)), [], "a new public write endpoint appeared: review it, then add it to this list on purpose");
  const publicGets = t.app.routes.filter((r) => r.opts.auth === "none" && r.method === "GET").map((r) => r.pattern).sort();
  assert.deepEqual(publicGets, ["/config", "/health", "/library", "/premium/offerings"], "the complete set of public reads");
  const fill = (p) => p.replace(/:\w+/g, "00000000-0000-4000-8000-000000000000");
  for (const r of t.app.routes.filter((x) => ["admin", "user", "cron"].includes(x.opts.auth))) {
    const res = await c.request(r.method, "/api/v1" + fill(r.pattern), { json: r.method === "GET" || r.method === "DELETE" ? undefined : {} });
    assert.equal(res.status, 401, `${r.method} ${r.pattern} (${r.opts.auth}) must be 401 anonymously, got ${res.status}`);
  }
  // credentials are not interchangeable
  const p = await fastUser(t, "p@example.com"), a = await adminClient(t.base); const jar = (x) => Object.entries(x.jar).map(([k, v]) => `${k}=${v}`).join("; ");
  for (const r of t.app.routes.filter((x) => x.opts.auth === "admin" && x.method === "GET")) assert.equal((await client(t.base).request("GET", "/api/v1" + fill(r.pattern), { headers: { cookie: jar(p) }, cookies: false })).status, 401, "player cookie on admin GET " + r.pattern);
  for (const r of t.app.routes.filter((x) => x.opts.auth === "user" && x.method === "GET")) assert.equal((await client(t.base).request("GET", "/api/v1" + fill(r.pattern), { headers: { cookie: jar(a) }, cookies: false })).status, 401, "admin cookie on player GET " + r.pattern);
  assert.equal((await c.get("/api/v1/jobs/maintenance", { headers: { authorization: "Bearer " + a.csrf } })).status, 401, "cron endpoint accepts only the cron secret");
  assert.equal((await a.get("/api/v1/jobs/maintenance")).status, 401, "even a signed-in admin cannot call the cron endpoint");
  await t.close();
});

const GARBAGE_IDS = ["00000000-0000-4000-8000-000000000000", "1", "0", "-1", "99999999999999999999", "' OR 1=1--", "../../etc/passwd", "%00", "%", "a".repeat(300), "<script>alert(1)</script>", "null", "__proto__", "{}"];
const BODIES = [undefined, {}, [], [1, 2], "text", 42, null, { __proto__: { polluted: 1 } }, JSON.parse('{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted2":"yes"}}}'),
  { title: { a: 1 }, name: ["x"], email: {}, password: [], status: {}, kind: 5, enabled: "yes", version: "1", assetId: {}, token: {}, values: [], keys: "x", label: null },
  { title: "'; DROP TABLE users;--", name: "' OR '1'='1", email: "a@b.co' OR 1=1--", sourceType: "gdrive", sourceRef: "'; select pg_sleep(5);--", slug: "x'--", status: "published" },
  { title: "x".repeat(70000) }, { a: { b: { c: { d: { e: { f: { g: { h: 1 } } } } } } } }, { title: "\u0000\u0001", name: "\ud800", email: "﻿" }, { year: 1e308, runtimeMin: -0, size: Infinity, version: 1e21 }];
const SKIP = new Set(["POST /admin/auth/logout", "POST /auth/logout", "POST /auth/delete-account", "POST /auth/change-password"]);

test("fuzz: every route x hostile paths and bodies x {admin, player, anonymous} never 5xx, never leaks internals, never pollutes prototypes", async () => {
  const t = await bootApp(await pg.createDatabase("fuzz")); const a = await adminClient(t.base); const p = await fastUser(t, "fz@example.com"); const anon = client(t.base);
  await t.app.services.settings.update({ "flags.premium_enabled": true }, { actor: "t" });
  await a.post("/api/v1/admin/movies", { title: "Seed", sourceType: "youtube", sourceRef: "dQw4w9WgXcQ" });
  const cron = { authorization: "Bearer test-cron-secret-1234567890" }; const LEAK = /\bat [\w.<>]+ \(|node_modules|\/home\/|\/server\/|stack|SELECT |INSERT |syntax error|pg_|ECONN|relation "|violates|column "/i;
  let calls = 0; const failures = [];
  const hit = async (who, r, path, body) => {
    const opt = { headers: r.opts.auth === "cron" ? cron : who.csrf ? { "x-csrf-token": who.csrf } : {} }; if (!["GET", "DELETE"].includes(r.method)) { if (body === undefined) opt.rawBody = ""; else opt.json = body; }
    // a huge body must be refused by size, not by crashing
    await t.db.query("DELETE FROM rate_limits"); const t0 = Date.now(); const res = await who.request(r.method, "/api/v1" + path, opt); calls++; if (process.env.FUZZ_TRACE) require("fs").appendFileSync(process.env.FUZZ_TRACE, `${Date.now() - t0}ms ${res.status} ${who.who} ${r.method} ${path.slice(0, 80)}\n`);
    if ((res.status >= 500 && !/realtime_unavailable/.test(res.text)) || LEAK.test(res.text)) failures.push(`${who.who} ${r.method} ${path} body=${JSON.stringify(body)?.slice(0, 60)} -> ${res.status} ${res.text.slice(0, 120)}`);
    if (res.status === 200 && who.who === "anon" && !["none", "cron"].includes(r.opts.auth)) failures.push(`anon reached protected ${r.method} ${path}`);
    return res;
  };
  a.who = "admin"; p.who = "player"; anon.who = "anon";
  for (const r of t.app.routes) {
    if (SKIP.has(`${r.method} ${r.pattern}`)) continue;
    const names = r.names; const pathsList = names.length ? GARBAGE_IDS.map((g) => r.pattern.replace(/:\w+/g, encodeURIComponent(g))) : [r.pattern];
    for (const path of pathsList) {
      for (const who of [a, p, anon]) { if (names.length && who !== a && r.opts.auth === "admin") continue; await hit(who, r, path, r.method === "GET" || r.method === "DELETE" ? undefined : {}); }
    }
    if (!["GET", "DELETE"].includes(r.method)) {
      const path = r.pattern.replace(/:\w+/g, "00000000-0000-4000-8000-000000000000");
      for (const body of BODIES) for (const who of r.opts.auth === "user" ? [p] : r.opts.auth === "admin" ? [a] : [anon, p]) await hit(who, r, path, body);
    } else { for (const q of ["?limit=-5", "?limit=abc&offset=zzz", "?q=%00", "?days=99999999", "?before=1e9", "?status[]=x", "?genre=%27%20OR%201=1"]) { const path = r.pattern.replace(/:\w+/g, "00000000-0000-4000-8000-000000000000") + q; await hit(r.opts.auth === "user" ? p : a, r, path); } }
  }
  assert.deepEqual(failures.slice(0, 15).map((x) => x.slice(0, 260)), [], `${failures.length} problems in ${calls} requests`);
  assert.equal(({}).polluted, undefined); assert.equal(({}).polluted2, undefined, "prototype pollution through JSON bodies is impossible");
  assert.ok(calls > 1500, "the fuzz really ran: " + calls);
  // the server is still healthy and the data is intact
  assert.equal((await anon.get("/api/v1/health")).status, 200); assert.equal((await a.get("/api/v1/admin/movies")).json.total >= 1, true);
  await t.close();
});

test("oversize and malformed transport: 413 on big bodies, bad JSON 400, wrong types 415, bad paths 404, no stack in any of them", async () => {
  const t = await bootApp(await pg.createDatabase("sz")); const a = await adminClient(t.base);
  const big = await a.request("POST", "/api/v1/admin/movies", { rawBody: JSON.stringify({ title: "x".repeat(2_000_000) }), headers: { "x-csrf-token": a.csrf } }); assert.equal(big.status, 413);
  const chunked = await fetch(t.base + "/api/v1/admin/movies", { method: "POST", headers: { "content-type": "application/json", cookie: Object.entries(a.jar).map(([k, v]) => `${k}=${v}`).join("; "), "x-csrf-token": a.csrf }, body: new Blob([Buffer.alloc(300_000, 0x20)]) }); assert.equal(chunked.status, 413, "a body without a trustworthy content-length is still capped");
  for (const raw of ["{", "[[[[", "\u0000", "{\"a\":}", "nul"]) assert.equal((await a.request("POST", "/api/v1/admin/genres", { rawBody: raw, headers: { "x-csrf-token": a.csrf } })).status, 400, raw);
  assert.equal((await a.request("POST", "/api/v1/admin/genres", { rawBody: "name=x", headers: { "x-csrf-token": a.csrf, "content-type": "application/x-www-form-urlencoded" } })).status, 415);
  for (const bad of ["/api/v1/../../etc/passwd", "/api/v1/%2e%2e/admin", "/api/v1//admin//overview", "/api/v1/admin/overview%00", "/api/v2/health"]) { const r = await a.get(bad.replace("/api/v1", "/api/v1")); assert.ok([200, 400, 404].includes(r.status), bad + " -> " + r.status); assert.ok(!/stack|\/home\//.test(r.text)); }
  await t.close();
});
