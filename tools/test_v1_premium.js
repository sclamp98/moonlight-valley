"use strict";
/* Premium access: provider authorization rules, session pool, waiting queue, reservations, entitlements, rewarded-ad
   verification, timeouts, recovery and concurrency. Real PostgreSQL, real HTTP. Time-based rules are tested by moving the
   stored deadlines into the past (the server uses the database clock), then letting the real code react. */
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { startPostgres } = require("./lib/pg-harness");
const { bootApp, adminClient, client, fastUser } = require("./lib/app-harness");

let pg; test.before(async () => { pg = await startPostgres(); }); test.after(async () => { if (pg) await pg.stop(); });
const J = (r) => r.json;

/** A booted app + admin with one active provider, one approved authorization, `slots` enabled slots and a test ad provider. */
async function world({ slots = 5, capacity = 5, ads = 3, services = {} } = {}) {
  const t = await bootApp(await pg.createDatabase("prem"), { services }); const a = await adminClient(t.base); t.a = a;
  const S = t.app.services;
  await S.settings.update({ "flags.premium_enabled": true, "ads.test_provider_enabled": true, "premium.capacity": capacity, "premium.ads_required": ads }, { actor: "t" });
  const p = (await a.post("/api/v1/admin/providers", { slug: "acme", name: "Acme Cinema", kind: "landing", landingUrl: "https://partner.example/watch" })).json.provider;
  await a.put("/api/v1/admin/providers/" + p.id, { status: "active" });
  const au = (await a.post("/api/v1/admin/authorizations", { providerId: p.id, basis: "license_agreement", reference: "CONTRACT-42", maxConcurrent: Math.max(slots, 1) })).json.id;
  await a.post(`/api/v1/admin/authorizations/${au}/status`, { status: "approved" });
  t.provider = p; t.auth = au; t.slotIds = [];
  for (let i = 1; i <= slots; i++) { const r = await a.post("/api/v1/admin/slots", { label: "Seat " + i, providerId: p.id, authorizationId: au, enabled: true }); assert.equal(r.status, 200, r.text); t.slotIds.push(r.json.id); }
  await a.post("/api/v1/admin/offerings", { providerId: p.id, title: "Acme Premiere Night" });
  const ad = await a.post("/api/v1/admin/ads/providers", { slug: "qa", name: "QA test provider", kind: "test", enabled: true, config: { minWatchS: 0 } }); assert.equal(ad.status, 200, ad.text); t.adProvider = ad.json.provider;
  t.n = 0; t.user = async (o) => fastUser(t, `p${++t.n}@example.com`, o);
  t.tick = () => S.premium.tick({ force: true });
  t.res = (id) => t.db.one("SELECT * FROM reservations WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1", [id]);
  t.age = (id, col, secs) => t.db.query(`UPDATE reservations SET ${col} = now() - make_interval(secs => $2::int) WHERE user_id = $1 AND state <> 'ended'`, [id, secs]);
  return t;
}
const status = async (u) => J(await u.get("/api/v1/premium/status"));
/** one full rewarded ad through the test provider */
async function watch(u) {
  const r = await u.post("/api/v1/ads/request"); if (r.status !== 200) return r;
  const s = await u.post(`/api/v1/ads/${r.json.adSessionId}/start`); if (s.status !== 200) return s;
  return u.post(`/api/v1/ads/${r.json.adSessionId}/complete`);
}
async function activate(t, u) { await u.post("/api/v1/premium/join"); for (let i = 0; i < 3; i++) { const r = await watch(u); assert.equal(r.status, 200, r.text); } return status(u); }

test("authorization rules: a slot can only be enabled under an approved, in-date authorization of an active provider", async () => {
  const t = await world({ slots: 0 }); const a = t.a;
  const mk = (b) => a.post("/api/v1/admin/slots", { label: "S" + Math.random().toString(36).slice(2, 6), providerId: t.provider.id, ...b });
  assert.equal((await mk({ enabled: true })).status, 422, "enabled without an authorization (same-table CHECK)");
  const pend = (await a.post("/api/v1/admin/authorizations", { providerId: t.provider.id, basis: "partner_api", reference: "pending-one", maxConcurrent: 2 })).json.id;
  assert.equal((await mk({ enabled: true, authorizationId: pend })).status, 422, "pending authorization");
  assert.equal((await mk({ enabled: false, authorizationId: pend })).status, 200, "a disabled slot may reference anything of its own provider");
  const other = (await a.post("/api/v1/admin/providers", { slug: "other", name: "Other", kind: "landing", landingUrl: "https://other.example" })).json.provider;
  assert.equal((await mk({ enabled: true, authorizationId: t.auth, providerId: other.id })).status, 422, "enabling under another provider's authorization (trigger)");
  assert.equal((await mk({ enabled: false, authorizationId: t.auth, providerId: other.id })).status, 409, "even a disabled slot cannot reference another provider's authorization (composite FK)");
  const exp = (await a.post("/api/v1/admin/authorizations", { providerId: t.provider.id, basis: "owned_content", reference: "will-expire", maxConcurrent: 1 })).json.id;
  await a.post(`/api/v1/admin/authorizations/${exp}/status`, { status: "approved" });
  const s1 = await mk({ enabled: true, authorizationId: exp }); assert.equal(s1.status, 200);
  assert.equal((await mk({ enabled: true, authorizationId: exp })).status, 422, "max_concurrent of the authorization is enforced");
  // expiry in the past: the database refuses to enable under it
  await t.db.query("UPDATE provider_authorizations SET valid_from = now() - interval '2 days' WHERE id = $1", [exp]);
  await t.db.query("UPDATE provider_authorizations SET valid_until = now() - interval '1 day' WHERE id = $1", [exp]);
  assert.equal((await t.db.one("SELECT state FROM premium_slots WHERE id = $1", [s1.json.id])).state, "disabled", "expiring an authorization disables its slots (trigger)");
  assert.equal((await a.put(`/api/v1/admin/slots/${s1.json.id}`, { enabled: true })).status, 422, "cannot re-enable under an expired authorization");
  // direct SQL cannot bypass it either (the app role may not, and neither may the owner, thanks to the trigger)
  await assert.rejects(t.db.query("INSERT INTO premium_slots (label, provider_id, state) VALUES ('raw', $1, 'enabled')", [t.provider.id]), /check|authoriz/i);
  // suspending the provider disables its slots; revoking an authorization ends reservations using it
  const good = (await a.post("/api/v1/admin/authorizations", { providerId: t.provider.id, basis: "license_agreement", reference: "live-one", maxConcurrent: 3 })).json.id;
  await a.post(`/api/v1/admin/authorizations/${good}/status`, { status: "approved" });
  const gs = (await mk({ enabled: true, authorizationId: good })).json.id; const u = await t.user(); await u.post("/api/v1/premium/join");
  assert.equal((await status(u)).state, "reserved");
  assert.equal((await a.post(`/api/v1/admin/authorizations/${good}/status`, { status: "revoked" })).status, 200);
  const st = await status(u); assert.equal(st.state, "ended"); assert.equal(st.endReason, "slot_lost");
  assert.equal((await t.db.one("SELECT state FROM premium_slots WHERE id = $1", [gs])).state, "disabled");
  assert.equal((await a.post(`/api/v1/admin/authorizations/${good}/status`, { status: "approved" })).status, 409, "a revoked authorization cannot be quietly re-approved");
  assert.equal((await a.put("/api/v1/admin/providers/" + t.provider.id, { status: "active", landingUrl: null })).status, 422, "an active provider needs a landing page");
  const audits = await t.db.rows("SELECT action, meta FROM audit_logs WHERE action LIKE 'admin.authorization.%'"); assert.ok(audits.some((x) => x.action === "admin.authorization.approved" && x.meta.reference === "CONTRACT-42"), "approval is audited with its evidence reference");
  await t.close();
});

test("happy path: join -> reserved -> 3 server-verified ads -> active entitlement -> launch -> verify token -> completes", async () => {
  const t = await world(); const u = await t.user();
  assert.equal((await client(t.base).get("/api/v1/premium/status")).status, 401);
  const j = J(await u.post("/api/v1/premium/join")); assert.equal(j.state, "reserved"); assert.equal(j.adsRequired, 3); assert.equal(j.adsVerified, 0);
  assert.equal(J(await u.post("/api/v1/premium/join")).reservationId, j.reservationId, "joining twice returns the same reservation");
  assert.equal((await u.post("/api/v1/premium/launch")).status, 403, "no launch before the ads are done");
  for (let i = 1; i <= 2; i++) { const r = await watch(u); assert.equal(r.status, 200); assert.equal(r.json.adsVerified, i); assert.equal((await status(u)).state, "reserved"); }
  assert.equal((await watch(u)).status, 200);
  const st = await status(u); assert.equal(st.state, "active"); assert.ok(st.secondsLeft > 3500 && st.secondsLeft <= 3600, "60 minutes by default");
  const l1 = J(await u.post("/api/v1/premium/launch")); assert.equal(l1.url, "https://partner.example/watch"); assert.equal(l1.title, "Acme Premiere Night");
  const v = (tok) => client(t.base).post("/api/v1/premium/verify-token", { token: tok });
  assert.equal((await v(l1.token)).json.valid, true);
  const l2 = J(await u.post("/api/v1/premium/launch")); assert.equal((await v(l1.token)).json.valid, false, "relaunching invalidates the previous token"); assert.equal((await v(l2.token)).json.valid, true);
  assert.equal((await v("x".repeat(30))).json.valid, false);
  assert.ok(!JSON.stringify(l2).includes("secret"));
  await t.db.query("UPDATE reservations SET ends_at = now() - interval '1 second' WHERE user_id = $1 AND state = 'active'", [u.id]); await t.db.query("UPDATE entitlements SET starts_at = now() - interval '2 hours', ends_at = now() - interval '1 second'");
  await t.tick(); const done = await status(u); assert.equal(done.state, "ended"); assert.equal(done.endReason, "completed");
  assert.equal((await v(l2.token)).json.valid, false, "the entitlement died with the session");
  assert.equal((await u.post("/api/v1/premium/launch")).status, 403);
  const kinds = (await t.db.rows("SELECT DISTINCT type FROM analytics_events")).map((r) => r.type); for (const k of ["premium.joined", "premium.activated", "premium.completed", "ads.verified"]) assert.ok(kinds.includes(k), k);
  await t.close();
});

test("gates: feature flag, verified email, suspended, queue disabled, reservations per hour, no capacity", async () => {
  const t = await world({ slots: 1, capacity: 1 }); const S = t.app.services;
  const u = await t.user(), unv = await t.user({ verified: false });
  await S.settings.update({ "flags.premium_enabled": false }, { actor: "t" }); assert.equal((await u.post("/api/v1/premium/join")).status, 403);
  await S.settings.update({ "flags.premium_enabled": true }, { actor: "t" });
  const r = await unv.post("/api/v1/premium/join"); assert.equal(r.status, 403); assert.equal(r.json.error, "verify_email");
  const first = await u.post("/api/v1/premium/join"); assert.equal(first.json.state, "reserved");
  await S.settings.update({ "premium.queue_enabled": false }, { actor: "t" });
  const w = await t.user(); const full = await w.post("/api/v1/premium/join"); assert.equal(full.status, 409); assert.equal(full.json.error, "full");
  assert.equal((await t.db.one("SELECT count(*)::int AS n FROM reservations WHERE user_id = $1", [w.id])).n, 0, "no reservation row is left behind when refused");
  await S.settings.update({ "premium.queue_enabled": true, "premium.max_reservations_per_hour": 2 }, { actor: "t" });
  const c = await t.user();
  for (let i = 0; i < 2; i++) { assert.equal((await c.post("/api/v1/premium/join")).status, 200); assert.equal((await c.post("/api/v1/premium/leave")).status, 200); }
  assert.equal((await c.post("/api/v1/premium/join")).status, 429, "cycling through the queue is rate limited");
  await t.a.put(`/api/v1/admin/slots/${t.slotIds[0]}`, { enabled: false });
  const z = await t.user(); assert.equal((await z.post("/api/v1/premium/join")).json.error, "no_capacity");
  await t.close();
});

test("queue: FIFO, offers, acceptance, offer expiry promotes the next, positions update, leaving mid-queue", async () => {
  const t = await world({ slots: 2, capacity: 2 }); const [u1, u2, u3, u4, u5] = [await t.user(), await t.user(), await t.user(), await t.user(), await t.user()];
  assert.equal(J(await u1.post("/api/v1/premium/join")).state, "reserved"); assert.equal(J(await u2.post("/api/v1/premium/join")).state, "reserved");
  const w3 = J(await u3.post("/api/v1/premium/join")), w4 = J(await u4.post("/api/v1/premium/join")), w5 = J(await u5.post("/api/v1/premium/join"));
  assert.deepEqual([w3.state, w3.position, w4.position, w5.position, w5.queueLength], ["waiting", 1, 2, 3, 3]);
  assert.equal(J(await u1.post("/api/v1/premium/leave")).state, "ended");
  const s3 = await status(u3); assert.equal(s3.state, "offered"); assert.ok(s3.offerSecondsLeft > 80 && s3.offerSecondsLeft <= 90);
  assert.equal((await status(u4)).position, 1, "everyone moves up");
  assert.equal((await u4.post("/api/v1/premium/accept")).status, 409, "only the offered user can accept");
  await t.age(u3.id, "offer_expires_at", -0); await t.db.query("UPDATE reservations SET offer_expires_at = now() - interval '1 second' WHERE user_id = $1 AND state = 'offered'", [u3.id]);
  const s3b = await status(u3); await t.tick(); const s3c = await status(u3);
  assert.equal(s3c.state, "ended"); assert.equal(s3c.endReason, "offer_expired");
  assert.equal((await status(u4)).state, "offered", "the next person in line gets the slot");
  assert.equal(J(await u4.post("/api/v1/premium/accept")).state, "reserved");
  assert.equal((await u4.post("/api/v1/premium/accept")).status, 409, "accepting twice");
  assert.equal(J(await u5.post("/api/v1/premium/leave")).state, "ended"); assert.equal((await status(u5)).queueLength, 0);
  assert.equal(await t.db.one("SELECT count(*)::int AS n FROM reservations WHERE state IN ('offered','reserved','active')").then((r) => r.n), 2);
  const waited = await t.db.maybeOne("SELECT props FROM analytics_events WHERE type = 'premium.promoted' ORDER BY id LIMIT 1"); assert.ok(waited && Number.isInteger(waited.props.wait_s), "queue wait time is recorded");
  void s3b;
  await t.close();
});

test("CONCURRENCY: 14 players race for 5 slots -> exactly 5 hold slots, 9 queue with distinct positions; duplicate joins create one reservation", async () => {
  const t = await world({ slots: 5, capacity: 5 }); const users = []; for (let i = 0; i < 14; i++) users.push(await t.user());
  const rs = await Promise.all(users.map((u) => u.post("/api/v1/premium/join"))); for (const r of rs) assert.equal(r.status, 200, r.text);
  const held = await t.db.rows("SELECT slot_id FROM reservations WHERE state IN ('offered','reserved','active')"); assert.equal(held.length, 5); assert.equal(new Set(held.map((h) => h.slot_id)).size, 5, "five different slots");
  const waiting = await t.db.rows("SELECT queue_seq FROM reservations WHERE state = 'waiting' ORDER BY queue_seq"); assert.equal(waiting.length, 9);
  const positions = []; for (const u of users) { const s = await status(u); if (s.state === "waiting") positions.push(s.position); } assert.deepEqual(positions.sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  // the same player hammering join at once
  const d = await t.user(); const dups = await Promise.all(Array.from({ length: 10 }, () => d.post("/api/v1/premium/join"))); for (const r of dups) assert.equal(r.status, 200);
  assert.equal((await t.db.one("SELECT count(*)::int AS n FROM reservations WHERE user_id = $1 AND state <> 'ended'", [d.id])).n, 1);
  // everyone with a slot leaves at once while the queue promotes: capacity is never exceeded and nobody is promoted twice
  const holders = []; for (const u of users) { const s = await status(u); if (s.state === "reserved") holders.push(u); }
  await Promise.all(holders.map((u) => u.post("/api/v1/premium/leave")));
  const live = await t.db.rows("SELECT slot_id, state FROM reservations WHERE state IN ('offered','reserved','active')"); assert.equal(live.length, 5); assert.equal(new Set(live.map((x) => x.slot_id)).size, 5); assert.ok(live.every((x) => x.state === "offered"));
  const order = await t.db.rows("SELECT queue_seq FROM reservations WHERE state = 'offered' ORDER BY queue_seq"); const firstWaiting = await t.db.maybeOne("SELECT min(queue_seq) AS m FROM reservations WHERE state = 'waiting'");
  assert.ok(order.every((o) => Number(o.queue_seq) < Number(firstWaiting.m)), "fairness: the five earliest waiters were the ones promoted");
  await assert.rejects(t.db.query("INSERT INTO reservations (user_id, state, slot_id, offered_at, offer_expires_at) SELECT $1, 'offered', slot_id, now(), now() FROM reservations WHERE state = 'offered' LIMIT 1", [(await t.user()).id]), /unique|duplicate/i, "the database itself refuses a second live reservation on a slot");
  await t.close();
});

test("heartbeats: stale waiting/reserved/active players are released; partial ad progress is carried to the next try", async () => {
  const t = await world({ slots: 1, capacity: 1 }); const [a, b, c] = [await t.user(), await t.user(), await t.user()];
  await a.post("/api/v1/premium/join"); await watch(a); await watch(a);
  await b.post("/api/v1/premium/join"); await c.post("/api/v1/premium/join");
  assert.equal((await status(b)).position, 1);
  assert.equal(J(await b.post("/api/v1/premium/heartbeat")).state, "waiting", "heartbeat keeps a place");
  await t.age(b.id, "last_heartbeat_at", 200);                         // b's browser closed: past the 90 s grace
  await t.age(a.id, "last_heartbeat_at", 200);                         // a closed their tab mid-reservation
  await t.tick();
  const sa = await status(a); assert.equal(sa.state, "ended"); assert.equal(sa.endReason, "abandoned");
  assert.equal((await status(b)).endReason, "abandoned", "the stale waiter is skipped");
  assert.equal((await status(c)).state, "offered", "c is next, not the stale b");
  const credit = await t.db.maybeOne("SELECT ads FROM user_ad_credits WHERE user_id = $1", [a.id]); assert.equal(credit && credit.ads, 2, "two verified ads were kept");
  await c.post("/api/v1/premium/leave");
  const back = J(await a.post("/api/v1/premium/join")); assert.equal(back.state, "reserved"); assert.equal(back.adsVerified, 2, "returning within the credit window resumes at 2/3");
  assert.equal((await watch(a)).status, 200); assert.equal((await status(a)).state, "active");
  // an active player whose browser vanished frees the slot
  await t.age(a.id, "last_heartbeat_at", 200); await t.tick(); assert.equal((await status(a)).endReason, "abandoned");
  // credit expiry
  await t.db.query("INSERT INTO user_ad_credits (user_id, ads, expires_at) VALUES ($1, 2, now() - interval '1 minute') ON CONFLICT (user_id) DO UPDATE SET expires_at = EXCLUDED.expires_at", [b.id]);
  assert.equal(J(await b.post("/api/v1/premium/join")).adsVerified, 0, "expired credit is ignored");
  await t.close();
});

test("reservation window: expires, but an ad that is actually playing keeps it alive up to the hard cap", async () => {
  const t = await world({ slots: 1, capacity: 1 }); const u = await t.user(), w = await t.user();
  await u.post("/api/v1/premium/join"); await w.post("/api/v1/premium/join");
  const ad = J(await u.post("/api/v1/ads/request")); await u.post(`/api/v1/ads/${ad.adSessionId}/start`);
  await t.db.query("UPDATE reservations SET reserve_expires_at = now() - interval '1 second' WHERE user_id = $1 AND state = 'reserved'", [u.id]); await t.tick();
  assert.equal((await status(u)).state, "reserved", "window extended because an ad is in flight");
  assert.equal(J(await u.post(`/api/v1/ads/${ad.adSessionId}/complete`)).ok, true);
  const ad2 = J(await u.post("/api/v1/ads/request")); await u.post(`/api/v1/ads/${ad2.adSessionId}/start`);
  await t.db.query("UPDATE reservations SET reserved_at = now() - interval '2000 seconds', reserve_expires_at = now() - interval '1 second' WHERE user_id = $1 AND state = 'reserved'", [u.id]); await t.tick();
  const s = await status(u); assert.equal(s.state, "ended"); assert.equal(s.endReason, "reserve_expired", "past the hard cap (900 s) nothing keeps the slot");
  assert.equal((await status(w)).state, "offered", "the waiting player got it");
  assert.equal((await t.db.one("SELECT state FROM ad_sessions WHERE id = $1", [ad2.adSessionId])).state, "expired", "the dangling ad session was closed");
  assert.equal((await t.db.one("SELECT ads FROM user_ad_credits WHERE user_id = $1", [u.id])).ads, 1, "the one verified ad is carried");
  await t.close();
});

test("ads: failures end the reservation, too-fast completion is refused, ownership and provider rules, attempt limits", async () => {
  const t = await world({ slots: 2, capacity: 2 }); const u = await t.user(), v = await t.user();
  assert.equal((await u.post("/api/v1/ads/request")).status, 409, "needs a reserved slot first");
  await u.post("/api/v1/premium/join"); await v.post("/api/v1/premium/join");
  const a1 = J(await u.post("/api/v1/ads/request")); assert.equal(J(await u.post("/api/v1/ads/request")).adSessionId, a1.adSessionId, "requesting again returns the ad already issued");
  assert.equal((await u.post(`/api/v1/ads/${a1.adSessionId}/complete`)).status, 409, "must be started first");
  assert.equal((await v.post(`/api/v1/ads/${a1.adSessionId}/start`)).status, 404, "another player cannot touch my ad session");
  assert.equal((await u.post(`/api/v1/ads/${a1.adSessionId}/start`)).status, 200); assert.equal((await u.post(`/api/v1/ads/${a1.adSessionId}/start`)).status, 200, "duplicate start is harmless");
  assert.equal((await v.post(`/api/v1/ads/${a1.adSessionId}/complete`)).status, 404);
  assert.equal((await u.post(`/api/v1/ads/${a1.adSessionId}/complete`)).status, 200);
  assert.equal((await u.post(`/api/v1/ads/${a1.adSessionId}/complete`)).json.duplicate, true, "completing twice never pays twice");
  assert.equal((await t.res(u.id)).ads_verified, 1);
  // minimum watch time is enforced on the SERVER clock
  await t.a.put("/api/v1/admin/ads/providers/" + t.adProvider.id, { config: { minWatchS: 20 } });
  const slow = J(await u.post("/api/v1/ads/request")); await u.post(`/api/v1/ads/${slow.adSessionId}/start`);
  const fast = await u.post(`/api/v1/ads/${slow.adSessionId}/complete`); assert.equal(fast.status, 422); assert.equal(fast.json.error, "too_fast"); assert.equal((await t.res(u.id)).ads_verified, 1);
  assert.equal((await u.post(`/api/v1/ads/${slow.adSessionId}/complete`)).status, 409, "a rejected session cannot be retried");
  // failures: three in a row end the reservation
  await t.a.put("/api/v1/admin/ads/providers/" + t.adProvider.id, { config: { minWatchS: 0 } });
  for (let i = 0; i < 2; i++) { const ad = J(await u.post("/api/v1/ads/request")); await u.post(`/api/v1/ads/${ad.adSessionId}/fail`, { reason: "no_fill" }); }
  assert.equal((await status(u)).state, "ended", "1 too_fast + 2 failures = 3 consecutive"); assert.equal((await status(u)).endReason, "ad_failures");
  // test provider can be switched off: no reward can come from it
  await t.app.services.settings.update({ "ads.test_provider_enabled": false }, { actor: "t" });
  assert.equal((await v.post("/api/v1/ads/request")).status, 503);
  await t.app.services.settings.update({ "ads.test_provider_enabled": true, "premium.ad_max_attempts": 2, "premium.ad_max_consecutive_failures": 2 }, { actor: "t" });
  const w = await t.user(); await w.post("/api/v1/premium/join");
  assert.equal((await watch(w)).status, 200); assert.equal((await watch(w)).status, 200);
  assert.equal((await t.res(w.id)).ad_attempts, 2);
  await t.close();
});

test("SSV callback: signature, timestamp, replay protection, idempotent redelivery, wrong provider, late callback", async () => {
  const t = await world({ ads: 2 }); const a = t.a;
  const prov = await a.post("/api/v1/admin/ads/providers", { slug: "ssv", name: "SSV partner", kind: "ssv_hmac", enabled: true, config: { minWatchS: 0 } });
  assert.equal(prov.status, 200); const secret = prov.json.secret; assert.ok(secret && secret.length >= 40, "secret returned once");
  assert.ok(!JSON.stringify((await a.get("/api/v1/admin/ads/providers")).json).includes(secret), "...and never again");
  assert.ok(!(await t.db.one("SELECT encode(secret_enc, 'escape') AS s FROM ad_providers WHERE slug = 'ssv'")).s.includes(secret), "stored sealed, not in plaintext");
  await a.put("/api/v1/admin/ads/providers/" + t.adProvider.id, { enabled: false });         // only the SSV provider is enabled now
  const u = await t.user(), pub = client(t.base);
  await u.post("/api/v1/premium/join");
  const issue = async () => { const r = J(await u.post("/api/v1/ads/request")); assert.equal(r.provider.kind, "ssv_hmac"); await u.post(`/api/v1/ads/${r.adSessionId}/start`); return r; };
  const sign = (nonce, txn, ts, key = secret) => crypto.createHmac("sha256", key).update(`${nonce}.${txn}.${ts}`).digest("hex");
  const cb = (b, sig, slug = "ssv") => pub.request("POST", `/api/v1/ads/callback/${slug}`, { json: b, headers: sig === null ? {} : { "x-mv-signature": sig } });
  const now = () => Math.floor(Date.now() / 1000);
  assert.equal((await u.post(`/api/v1/ads/${(await issue()).adSessionId}/complete`)).status, 403, "the player's browser cannot complete a provider-verified ad");
  await t.db.query("UPDATE ad_sessions SET state = 'failed' WHERE state = 'started'");

  const ad = await issue(), txn = "txn-" + crypto.randomBytes(6).toString("hex"), ts = now();
  assert.equal((await cb({ nonce: ad.nonce, txn, ts }, null)).status, 401, "unsigned");
  assert.equal((await cb({ nonce: ad.nonce, txn, ts }, sign(ad.nonce, txn, ts, "wrong-secret"))).status, 401, "bad signature");
  assert.equal((await cb({ nonce: ad.nonce, txn, ts: ts - 3600 }, sign(ad.nonce, txn, ts - 3600))).status, 401, "stale timestamp (replay of an old capture)");
  assert.equal((await cb({ nonce: ad.nonce, txn: "x", ts }, sign(ad.nonce, "x", ts))).status, 400, "malformed");
  assert.equal((await cb({ nonce: ad.nonce, txn, ts: String(ts) }, sign(ad.nonce, txn, ts))).status, 400, "ts must be a number");
  assert.equal((await cb({ nonce: ad.nonce, txn, ts }, sign(ad.nonce, txn, ts), "nope")).status, 404, "unknown provider");
  assert.equal((await t.res(u.id)).ads_verified, 0, "nothing was credited by any rejected call");
  const ok = await cb({ nonce: ad.nonce, txn, ts }, sign(ad.nonce, txn, ts)); assert.equal(ok.status, 200); assert.equal((await t.res(u.id)).ads_verified, 1);
  const again = await cb({ nonce: ad.nonce, txn, ts }, sign(ad.nonce, txn, ts)); assert.equal(again.status, 200); assert.equal(again.json.duplicate, true); assert.equal((await t.res(u.id)).ads_verified, 1, "provider retry does not pay twice");
  const replay = await cb({ nonce: ad.nonce, txn: "other-txn-1", ts }, sign(ad.nonce, "other-txn-1", ts)); assert.equal(replay.status, 409, "a different transaction for an already-paid session");
  const ad2 = await issue(); const reuse = await cb({ nonce: ad2.nonce, txn, ts }, sign(ad2.nonce, txn, ts)); assert.equal(reuse.status, 409, "one provider transaction id can pay once, ever (unique index)");
  assert.equal((await t.res(u.id)).ads_verified, 1);
  assert.equal((await cb({ nonce: "n".repeat(30), txn: "txn-unknown-1", ts }, sign("n".repeat(30), "txn-unknown-1", ts))).status, 404);
  const ok2 = await cb({ nonce: ad2.nonce, txn: "txn-second-1", ts }, sign(ad2.nonce, "txn-second-1", ts)); assert.equal(ok2.status, 200);
  assert.equal((await status(u)).state, "active", "2 server-verified ads unlock the session");
  // a callback that arrives after the player left: the genuinely watched ad is credited, not lost
  await u.post("/api/v1/premium/leave"); const v = await t.user(); await v.post("/api/v1/premium/join");
  const adv = J(await v.post("/api/v1/ads/request")); await v.post(`/api/v1/ads/${adv.adSessionId}/start`);
  await t.db.query("UPDATE reservations SET state = 'ended', ended_at = now(), end_reason = 'user_left' WHERE user_id = $1 AND state = 'reserved'", [v.id]);
  const late = await cb({ nonce: adv.nonce, txn: "txn-late-1", ts }, sign(adv.nonce, "txn-late-1", ts)); assert.equal(late.status, 200);
  assert.equal((await t.db.one("SELECT ads FROM user_ad_credits WHERE user_id = $1", [v.id])).ads, 1);
  // disabled provider / rotated secret
  const rot = await a.post(`/api/v1/admin/ads/providers/${prov.json.provider.id}/rotate-secret`, {}); assert.notEqual(rot.json.secret, secret);
  const w = await t.user(); await w.post("/api/v1/premium/join"); const adw = J(await w.post("/api/v1/ads/request")); await w.post(`/api/v1/ads/${adw.adSessionId}/start`);
  assert.equal((await cb({ nonce: adw.nonce, txn: "txn-rot-1", ts }, sign(adw.nonce, "txn-rot-1", ts))).status, 401, "the old secret stopped working");
  assert.equal((await cb({ nonce: adw.nonce, txn: "txn-rot-1", ts }, sign(adw.nonce, "txn-rot-1", ts, rot.json.secret))).status, 200);
  const denied = await t.db.rows("SELECT meta FROM audit_logs WHERE action = 'ads.callback' AND outcome = 'denied'"); assert.ok(denied.length >= 4, "rejected callbacks are audited");
  await t.close();
});

test("admin controls: snapshot, end a session, clear the queue, disable a slot (slot_lost + promotion), settings change takes effect, realtime pings", async () => {
  const pings = []; const ably = { configured: true, publish: async (ch, name, data) => { pings.push({ ch, name, data }); return true; }, tokenRequest: (cid, cap) => ({ clientId: cid, capability: JSON.stringify(cap) }) };
  const t = await world({ slots: 2, capacity: 2, services: { ably } }); const a = t.a;
  const [u1, u2, u3, u4] = [await t.user(), await t.user(), await t.user(), await t.user()];
  for (const u of [u1, u2, u3, u4]) await u.post("/api/v1/premium/join");
  const snap = (await a.get("/api/v1/admin/premium")).json; assert.equal(snap.slots.length, 2); assert.equal(snap.queue.length, 2); assert.equal(snap.capacity.used, 2); assert.deepEqual(snap.queue.map((q) => q.position), [1, 2]);
  assert.ok(pings.some((p) => p.ch === `mv-premium-${u1.id}` && p.data.state === "reserved"), "Ably is pinged on state changes (best effort, never the source of truth)");
  assert.equal((await client(t.base).get("/api/v1/admin/premium")).status, 401);
  const r1 = snap.slots.find((s) => s.user_email === u1.email).reservation_id;
  assert.equal((await a.post(`/api/v1/admin/reservations/${r1}/end`, {})).status, 200);
  assert.equal((await status(u1)).endReason, "admin"); assert.equal((await status(u3)).state, "offered", "freed slot goes to the head of the queue");
  assert.equal((await a.post("/api/v1/admin/reservations/00000000-0000-4000-8000-000000000000/end", {})).status, 404);
  assert.equal((await a.put(`/api/v1/admin/slots/${snap.slots.find((s) => s.user_email === u2.email).id}`, { enabled: false })).status, 200);
  assert.equal((await status(u2)).endReason, "slot_lost"); assert.equal((await status(u4)).state, "waiting", "disabled slot is not reused");
  const clear = await a.post("/api/v1/admin/queue/clear", {}); assert.equal(clear.json.removed, 1); assert.equal((await status(u4)).endReason, "admin");
  // dashboard timing change applies without a restart: ads_required 3 -> 1
  await a.put("/api/v1/admin/settings", { values: { "premium.ads_required": 1 } });
  const n = await t.user(); await a.put(`/api/v1/admin/slots/${snap.slots.find((s) => s.user_email === u2.email).id}`, { enabled: true });
  await n.post("/api/v1/premium/join"); await u3.post("/api/v1/premium/accept"); assert.equal((await watch(u3)).status, 200); assert.equal((await status(u3)).state, "active", "one ad is now enough");
  assert.equal((await a.put("/api/v1/admin/settings", { values: { "premium.capacity": 1 } })).status, 200);
  assert.equal((await status(u3)).state, "active", "lowering capacity never kills a running session");
  assert.equal((await client(t.base).get("/api/v1/premium/realtime-token")).status, 401);
  const u5 = await t.user(); const rt = await u5.get("/api/v1/premium/realtime-token"); assert.equal(rt.status, 200); assert.deepEqual(JSON.parse(rt.json.tokenRequest.capability), { [`mv-premium-${u5.id}`]: ["subscribe"] }, "subscribe to your own channel only");
  await t.close();
});

test("maintenance: runs every step, records itself, is idempotent and overlap-safe; reaper works without any player polling", async () => {
  const t = await world({ slots: 1, capacity: 1 }); const u = await t.user(), w = await t.user();
  await u.post("/api/v1/premium/join"); await w.post("/api/v1/premium/join"); await t.age(u.id, "last_heartbeat_at", 500);
  const cron = { authorization: "Bearer test-cron-secret-1234567890" }; const c = client(t.base);
  const r = await c.get("/api/v1/jobs/maintenance", { headers: cron }); assert.equal(r.status, 200); assert.equal(r.json.ok, true); assert.ok(r.json.steps.premium && r.json.steps.analytics && r.json.steps.assets && r.json.steps.mail);
  assert.equal((await t.res(u.id)).end_reason, "abandoned"); assert.equal((await t.res(w.id)).state, "offered", "promotion happened from the job alone");
  const [x, y] = await Promise.all([c.get("/api/v1/jobs/maintenance", { headers: cron }), c.get("/api/v1/jobs/maintenance", { headers: cron })]); assert.equal(x.status + y.status, 400);
  assert.ok((await t.db.one("SELECT count(*)::int AS n FROM job_runs WHERE job = 'maintenance'")).n >= 1);
  const sys = await t.a.get("/api/v1/admin/system/status"); assert.equal(sys.status, 200); assert.equal(sys.json.database.ok, true); assert.equal(sys.json.maintenanceStale, false);
  assert.ok(sys.json.jobs.some((j) => j.job === "maintenance" && j.ok));
  await t.close();
});
