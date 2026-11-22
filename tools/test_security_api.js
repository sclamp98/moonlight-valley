"use strict";
/* node tools/test_security_api.js   — security checks on the real api/*.js handlers (no network, no Ably). */
process.env.ABLY_API_KEY = "testkey.abc:testsecretvalue1234567890";
process.env.MV_ROOM_SECRET = "test-room-secret-0123456789abcdef";
const mv = require("../api/_mv.js"), room = require("../api/room.js"), auth = require("../api/auth.js");
let fails = 0; const ok = (c, m, x) => { console.log((c ? "  PASS  " : "  FAIL  ") + m + (x !== undefined ? "  [" + x + "]" : "")); if (!c) fails++; };

function call(h, { method = "POST", headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const req = { method, headers: { host: "game.example", ...headers }, body, socket: { remoteAddress: "1.2.3.4" } };
    const res = { headers: {}, statusCode: 200, headersSent: false, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(t) { this.headersSent = true; let j = null; try { j = JSON.parse(t); } catch (e) { /* */ } resolve({ code: this.statusCode, json: j, text: t, h: this.headers }); } };
    Promise.resolve(h(req, res)).catch((e) => resolve({ code: -1, text: String(e) }));
  });
}
const J = { "content-type": "application/json", origin: "https://game.example" };
(async () => {
  console.log("== normal flow still works");
  mv.resetLimits();
  const r = await call(room, { headers: J, body: {} });
  ok(r.code === 200 && /^MV2\./.test(r.json.code), "POST /api/room makes an invite");
  const [, roomId, key] = r.json.code.split(".");
  const a = await call(auth, { headers: J, body: { roomId, key, clientId: "player1" } });
  ok(a.code === 200 && a.json.keyName === "testkey.abc" && !a.text.includes("testsecretvalue"), "valid invite gets a token request, with no secret in it");
  ok(Object.keys(JSON.parse(a.json.capability)).join() === "mv:" + roomId, "token is limited to that one channel");
  ok(a.h["x-content-type-options"] === "nosniff" && a.h["cache-control"] === "no-store", "nosniff + no-store headers");
  ok(!Object.keys(a.h).some((k) => k.startsWith("access-control-")), "no CORS headers are ever sent");

  console.log("== wrong requests are refused");
  mv.resetLimits();
  ok((await call(auth, { method: "GET", headers: J })).code === 405, "GET /api/auth -> 405");
  ok((await call(room, { method: "PUT", headers: J })).code === 405, "PUT /api/room -> 405");
  ok((await call(auth, { headers: { ...J, origin: "https://evil.example" }, body: { roomId, key, clientId: "x" } })).code === 403, "cross-site Origin -> 403");
  ok((await call(room, { headers: { origin: "https://evil.example" }, body: {} })).code === 403, "cross-site Origin on /api/room -> 403");
  ok((await call(auth, { headers: { "content-type": "application/json", "sec-fetch-site": "cross-site" }, body: { roomId, key, clientId: "x" } })).code === 403, "Sec-Fetch-Site: cross-site without Origin -> 403");
  ok((await call(auth, { headers: { origin: J.origin, "content-type": "text/plain" }, body: "{}" })).code === 415, "text/plain (a CSRF-style simple request) -> 415");
  process.env.MV_ALLOWED_ORIGINS = "https://other.example";
  ok((await call(room, { headers: { origin: "https://other.example" }, body: {} })).code === 200, "an origin listed in MV_ALLOWED_ORIGINS is accepted");
  delete process.env.MV_ALLOWED_ORIGINS;
  ok((await call(auth, { headers: J, body: { roomId, key: "A".repeat(43), clientId: "p" } })).code === 403, "wrong key -> 403");
  const other = await call(room, { headers: J, body: {} }); const [, r2] = other.json.code.split(".");
  ok((await call(auth, { headers: J, body: { roomId: r2, key, clientId: "p" } })).code === 403, "a key from another room can't be used (no IDOR)");
  ok((await call(auth, { headers: J, body: { roomId: "../../etc", key, clientId: "p" } })).code === 400, "malformed room id -> 400");
  ok((await call(auth, { headers: J, body: { roomId, key, clientId: "<script>" } })).code === 400, "malformed client id -> 400");
  ok((await call(auth, { headers: J, body: [roomId, key] })).code === 400, "array body -> 400");
  ok((await call(auth, { headers: J, body: "not json" })).code === 400, "garbage body -> 400");
  ok((await call(auth, { headers: { ...J, "content-length": "999999" }, body: { roomId, key, clientId: "p" } })).code === 400, "oversized Content-Length -> refused");
  ok((await call(auth, { headers: J, body: { roomId, key, clientId: "p", pad: "x".repeat(5000) } })).code === 400, "oversized body -> refused");
  const old = mv.newRoomId(Date.now() - 13 * 3600e3), oldKey = mv.roomKey(process.env.MV_ROOM_SECRET, old);
  ok((await call(auth, { headers: J, body: { roomId: old, key: oldKey, clientId: "p" } })).code === 403, "an expired room (12 h) is refused even with a valid key");
  const priv = { ...J }; const x = await call(auth, { headers: J, body: { roomId, key: key.slice(0, -1) + (key.endsWith("A") ? "B" : "A"), clientId: "p" } });
  ok(x.code === 403 && !/stack|\bat\s+\/|secret|testkey/i.test(x.text), "error bodies reveal nothing internal", x.text);

  console.log("== rate limiting");
  mv.resetLimits();
  const codes = []; for (let i = 0; i < 9; i++) codes.push((await call(room, { headers: J, body: {} })).code);
  ok(codes.slice(0, 6).every((c) => c === 200) && codes.slice(6).every((c) => c === 429), "room: 6 per minute per client, then 429", codes.join());
  const lim = await call(room, { headers: J, body: {} });
  ok(lim.code === 429 && +lim.h["retry-after"] >= 1, "429 carries Retry-After", lim.h["retry-after"]);
  mv.resetLimits(); const ac = []; for (let i = 0; i < 24; i++) ac.push((await call(auth, { headers: J, body: { roomId, key, clientId: "p" } })).code);
  ok(ac.slice(0, 20).every((c) => c === 200) && ac.slice(20).every((c) => c === 429), "auth: 20 per minute per client, then 429");
  mv.resetLimits(); let g = 0; for (let i = 0; i < 130; i++) { const rr = await call(room, { headers: { ...J, "x-real-ip": "10.0." + (i >> 8) + "." + (i & 255) }, body: {} }); if (rr.code === 200) g++; }
  ok(g === 120, "room: one instance never mints more than 120/min in total, even from many addresses", g);

  console.log("== internal errors are not leaked");
  mv.resetLimits(); const saved = process.env.MV_ROOM_SECRET; process.env.MV_ROOM_SECRET = "short";
  const nc = await call(room, { headers: J, body: {} }); process.env.MV_ROOM_SECRET = saved;
  ok(nc.code === 503 && !/short/.test(nc.text), "missing/short config -> 503, no values shown");
  const boom = mv.endpoint("room", async () => { throw new Error("db password hunter2 at /var/task/x.js:1"); });
  const be = await call(boom, { headers: J, body: {} }); mv.resetLimits();
  ok(be.code === 500 && !/hunter2|var\/task/.test(be.text), "an unexpected exception -> generic 500", be.text);
  console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED"); process.exit(fails ? 1 : 0);
})();
