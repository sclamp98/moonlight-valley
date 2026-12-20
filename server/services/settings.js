"use strict";
/* System settings: typed registry + overrides stored in system_settings.

   * The registry below is the single source of truth for every setting's default, type, range and description.
   * The database stores only OVERRIDES, so a new setting needs no migration and "no row" means "default".
   * Every value is validated strictly (no string->number coercion) and cross-checked against the others before it is
     saved, so the dashboard can never store a combination the premium engine could not run with.
   * Per-process cache (5 s) keeps hot paths off the database; a change is visible to other server instances within
     that window. */
const { audit } = require("../audit");

const D = (key, group, type, def, extra) => ({ key, group, type, default: def, ...extra });

const DEFINITIONS = [
  // ---- Premium access (initial defaults approved for the project) --------------------------------------------------
  D("premium.ads_required", "premium", "int", 3, { min: 1, max: 10, unit: "ads", label: "Verified ads per unlock", description: "Completed, server-verified rewarded ads needed to unlock one session." }),
  D("premium.access_minutes", "premium", "int", 60, { min: 5, max: 240, unit: "min", label: "Maximum access duration", description: "Hard length of one premium session." }),
  D("premium.capacity", "premium", "int", 5, { min: 1, max: 100, unit: "sessions", label: "Concurrent session capacity", description: "Authorized sessions that may be active at the same time." }),
  D("premium.queue_enabled", "premium", "bool", true, { label: "Waiting queue", description: "When capacity is full, queue users instead of refusing them." }),
  D("premium.offer_ack_s", "premium", "int", 90, { min: 15, max: 600, unit: "s", label: "Offer acceptance time", description: "How long a promoted queue user has to accept the slot held for them." }),
  D("premium.reservation_ad_window_s", "premium", "int", 480, { min: 60, max: 1800, unit: "s", label: "Ad window", description: "How long a reserved user has to finish the required ads before the slot is released." }),
  D("premium.reservation_ad_window_max_s", "premium", "int", 900, { min: 60, max: 3600, unit: "s", label: "Ad window hard cap", description: "Absolute upper bound on a reservation, including any in-flight extension." }),
  D("premium.reservation_heartbeat_s", "premium", "int", 15, { min: 5, max: 60, unit: "s", label: "Reservation heartbeat interval" }),
  D("premium.reservation_heartbeat_grace_s", "premium", "int", 45, { min: 10, max: 300, unit: "s", label: "Reservation heartbeat grace", description: "Missed-heartbeat time after which a reserved slot is freed (closed browser, lost connection)." }),
  D("premium.queue_heartbeat_s", "premium", "int", 30, { min: 5, max: 120, unit: "s", label: "Queue heartbeat interval" }),
  D("premium.queue_heartbeat_grace_s", "premium", "int", 90, { min: 10, max: 600, unit: "s", label: "Queue heartbeat grace", description: "Waiting users who stop heartbeating are skipped at promotion time." }),
  D("premium.queue_idle_retain_s", "premium", "int", 600, { min: 0, max: 3600, unit: "s", label: "Idle queue entry retention", description: "How long an inactive waiting entry keeps its position before it is dropped." }),
  D("premium.active_heartbeat_s", "premium", "int", 30, { min: 5, max: 120, unit: "s", label: "Active-session heartbeat interval" }),
  D("premium.active_heartbeat_grace_s", "premium", "int", 90, { min: 10, max: 600, unit: "s", label: "Active-session heartbeat grace", description: "Missed-heartbeat time after which an active session is treated as abandoned." }),
  D("premium.ad_inflight_extension_s", "premium", "int", 90, { min: 0, max: 300, unit: "s", label: "In-flight ad extension", description: "An ad already playing when the window ends may finish within this extra time." }),
  D("premium.ad_max_consecutive_failures", "premium", "int", 3, { min: 1, max: 10, unit: "ads", label: "Max consecutive ad failures" }),
  D("premium.ad_max_attempts", "premium", "int", 6, { min: 1, max: 30, unit: "ads", label: "Max ad attempts per reservation" }),
  D("premium.carry_partial_ads", "premium", "bool", true, { label: "Carry over partial ad progress", description: "Verified ads from an interrupted reservation count toward the user's next one." }),
  D("premium.partial_ad_credit_ttl_s", "premium", "int", 1800, { min: 60, max: 86400, unit: "s", label: "Partial-credit lifetime" }),
  D("premium.max_reservations_per_hour", "premium", "int", 6, { min: 1, max: 60, unit: "reservations", label: "Reservations per user per hour", description: "Stops a user cycling through slots." }),
  D("premium.requires_verified_account", "premium", "bool", true, { label: "Require a verified account", description: "Guests cannot reserve premium capacity (clearing cookies would otherwise bypass limits)." }),
  // ---- Player accounts --------------------------------------------------------------------------------------------
  D("users.registration_open", "users", "bool", true, { label: "Open registration", description: "Allow new player accounts to be created." }),
  D("users.session_days", "users", "int", 30, { min: 1, max: 365, unit: "days", label: "Player session lifetime" }),
  D("users.session_idle_days", "users", "int", 7, { min: 1, max: 90, unit: "days", label: "Player idle timeout" }),
  D("users.max_sessions", "users", "int", 5, { min: 1, max: 20, unit: "sessions", label: "Concurrent sessions per player" }),
  D("users.login_lockout_threshold", "users", "int", 8, { min: 3, max: 50, unit: "attempts", label: "Failed player logins before lockout" }),
  D("users.login_lockout_minutes", "users", "int", 15, { min: 1, max: 1440, unit: "min", label: "Player lockout duration" }),
  // ---- Library / uploads ---------------------------------------------------------------------------------------------
  D("library.upload_url_ttl_s", "library", "int", 300, { min: 60, max: 3600, unit: "s", label: "Upload link lifetime", description: "How long a presigned upload URL works." }),
  D("library.poster_max_kb", "library", "int", 5120, { min: 64, max: 20480, unit: "KB", label: "Poster size limit" }),
  D("library.banner_max_kb", "library", "int", 8192, { min: 64, max: 20480, unit: "KB", label: "Banner size limit" }),
  D("library.subtitle_max_kb", "library", "int", 1024, { min: 8, max: 4096, unit: "KB", label: "Subtitle size limit" }),
  // ---- Advertising ---------------------------------------------------------------------------------------------------
  D("ads.test_provider_enabled", "ads", "bool", false, { label: "Allow the test ad provider", description: "Development/QA only. Lets the built-in test provider grant rewards. Keep OFF in production." }),
  D("ads.session_ttl_s", "ads", "int", 300, { min: 30, max: 1800, unit: "s", label: "Ad session lifetime", description: "How long an issued ad session can be completed." }),
  D("ads.callback_skew_s", "ads", "int", 300, { min: 30, max: 3600, unit: "s", label: "Callback timestamp tolerance", description: "Provider callbacks older/newer than this are rejected (replay protection)." }),
  // ---- Analytics / operations ----------------------------------------------------------------------------------------
  D("analytics.retention_days", "ops", "int", 180, { min: 7, max: 1825, unit: "days", label: "Analytics event retention" }),
  D("analytics.client_events_enabled", "ops", "bool", true, { label: "Accept client analytics events" }),
  D("ops.audit_retention_days", "ops", "int", 365, { min: 30, max: 3650, unit: "days", label: "Audit log retention", description: "Rows older than this may be purged by the owner-run retention script." }),
  // ---- Feature flags read by the game (default = existing behaviour) -------------------------------------------------
  D("flags.library_backend", "flags", "enum", "legacy", { values: ["legacy", "v1"], label: "Movie library source", description: "legacy = the existing KV library (default). v1 = this database. Changing this does not touch production until you decide to." }),
  D("flags.premium_enabled", "flags", "bool", false, { label: "Premium Content visible in Cinema", description: "Shows the Premium Content option to players when the game integration is on." }),
  // ---- Admin security ------------------------------------------------------------------------------------------------
  D("security.admin_idle_timeout_min", "security", "int", 30, { min: 5, max: 480, unit: "min", label: "Admin idle timeout" }),
  D("security.admin_session_max_hours", "security", "int", 8, { min: 1, max: 72, unit: "h", label: "Admin session lifetime" }),
  D("security.admin_max_sessions", "security", "int", 5, { min: 1, max: 20, unit: "sessions", label: "Concurrent admin sessions" }),
  D("security.admin_lockout_threshold", "security", "int", 10, { min: 3, max: 50, unit: "attempts", label: "Failed logins before lockout" }),
  D("security.admin_lockout_minutes", "security", "int", 15, { min: 1, max: 1440, unit: "min", label: "Lockout duration" }),
];

const BY_KEY = new Map(DEFINITIONS.map((d) => [d.key, d]));

/** Strict per-value validation. Returns { ok:true, value } or { ok:false, error }. */
function validateValue(def, raw) {
  if (def.type === "bool") return typeof raw === "boolean" ? { ok: true, value: raw } : { ok: false, error: "must be true or false" };
  if (def.type === "int") {
    if (typeof raw !== "number" || !Number.isInteger(raw)) return { ok: false, error: "must be a whole number" };
    if (raw < def.min || raw > def.max) return { ok: false, error: `must be between ${def.min} and ${def.max}` };
    return { ok: true, value: raw };
  }
  if (def.type === "enum") return typeof raw === "string" && def.values.includes(raw) ? { ok: true, value: raw } : { ok: false, error: "must be one of: " + def.values.join(", ") };
  return { ok: false, error: "unsupported setting type" };
}

/** Cross-field rules, evaluated on the full effective set. Returns a list of { keys, error }. */
function crossChecks(v) {
  const bad = [];
  if (v["premium.reservation_ad_window_s"] > v["premium.reservation_ad_window_max_s"]) bad.push({ keys: ["premium.reservation_ad_window_s", "premium.reservation_ad_window_max_s"], error: "the ad window cannot be longer than its hard cap" });
  for (const p of ["reservation", "queue", "active"]) {
    const hb = v[`premium.${p}_heartbeat_s`], gr = v[`premium.${p}_heartbeat_grace_s`];
    if (gr < hb * 2) bad.push({ keys: [`premium.${p}_heartbeat_s`, `premium.${p}_heartbeat_grace_s`], error: "the grace period must be at least twice the heartbeat interval" });
  }
  if (v["premium.ad_max_consecutive_failures"] > v["premium.ad_max_attempts"]) bad.push({ keys: ["premium.ad_max_consecutive_failures", "premium.ad_max_attempts"], error: "consecutive failures cannot exceed total attempts" });
  if (v["security.admin_idle_timeout_min"] > v["security.admin_session_max_hours"] * 60) bad.push({ keys: ["security.admin_idle_timeout_min", "security.admin_session_max_hours"], error: "the idle timeout cannot exceed the session lifetime" });
  return bad;
}

class SettingsError extends Error { constructor(details) { super("invalid settings"); this.details = details; } }

function createSettings(db, { ttlMs = 5000 } = {}) {
  let cache = null, cacheAt = 0;
  const invalidate = () => { cache = null; };

  async function overrides(q = db) {
    const rows = await q.rows("SELECT key, value, version, updated_at, updated_by FROM system_settings");
    return new Map(rows.map((r) => [r.key, r]));
  }
  function effective(over) {
    const out = {};
    for (const d of DEFINITIONS) {
      const o = over.get(d.key); const v = o ? validateValue(d, o.value) : null;
      out[d.key] = v && v.ok ? v.value : d.default;          // a stale/invalid stored value falls back to the default instead of breaking the server
    }
    return out;
  }
  async function all() {
    if (cache && Date.now() - cacheAt < ttlMs) return cache;
    cache = effective(await overrides()); cacheAt = Date.now(); return cache;
  }
  async function get(key) {
    if (!BY_KEY.has(key)) throw new Error("unknown setting " + key);
    return (await all())[key];
  }
  /** Definitions + effective value + whether it is overridden (for the dashboard). */
  async function describe() {
    const over = await overrides(), eff = effective(over);
    return DEFINITIONS.map((d) => ({ ...d, value: eff[d.key], overridden: over.has(d.key), updatedAt: over.get(d.key) ? over.get(d.key).updated_at : null, updatedBy: over.get(d.key) ? over.get(d.key).updated_by : null }));
  }

  /** Atomically apply a batch { key: value }. Throws SettingsError(details[]) if any value or combination is invalid. */
  async function update(values, { actor, ctx } = {}) {
    if (!values || typeof values !== "object" || Array.isArray(values)) throw new SettingsError([{ key: null, error: "expected an object of settings" }]);
    const keys = Object.keys(values);
    if (!keys.length || keys.length > 50) throw new SettingsError([{ key: null, error: "send between 1 and 50 settings" }]);
    const problems = [], clean = {};
    for (const k of keys) {
      const def = BY_KEY.get(k);
      if (!def) { problems.push({ key: k, error: "unknown setting" }); continue; }
      const v = validateValue(def, values[k]);
      if (!v.ok) problems.push({ key: k, error: v.error }); else clean[k] = v.value;
    }
    if (problems.length) throw new SettingsError(problems);
    const res = await db.tx(async (t) => {
      await t.query("SELECT pg_advisory_xact_lock(hashtext('mv_settings'))");
      const before = effective(await overrides(t));
      const after = { ...before, ...clean };
      const cross = crossChecks(after);
      if (cross.length) throw new SettingsError(cross.map((c) => ({ key: c.keys.join(" / "), error: c.error })));
      const changes = [];
      for (const [k, v] of Object.entries(clean)) {
        if (before[k] === v) continue;
        await t.query(
          `INSERT INTO system_settings (key, value, updated_by) VALUES ($1, $2::jsonb, $3)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, version = system_settings.version + 1, updated_at = now(), updated_by = EXCLUDED.updated_by`,
          [k, JSON.stringify(v), actor || null]);
        changes.push({ key: k, from: before[k], to: v });
      }
      if (changes.length) await audit(t, { actorType: "admin", actorId: actor, action: "admin.settings.update", targetType: "settings", meta: { changes } }, ctx);
      return { changes };
    });
    invalidate();
    return res;
  }

  /** Drop overrides so the listed keys return to their defaults. */
  async function reset(keys, { actor, ctx } = {}) {
    if (!Array.isArray(keys) || !keys.length || keys.length > 100 || keys.some((k) => !BY_KEY.has(k))) throw new SettingsError([{ key: null, error: "unknown or missing setting keys" }]);
    const res = await db.tx(async (t) => {
      await t.query("SELECT pg_advisory_xact_lock(hashtext('mv_settings'))");
      const before = effective(await overrides(t));
      const afterOver = await overrides(t); keys.forEach((k) => afterOver.delete(k));
      const cross = crossChecks(effective(afterOver));
      if (cross.length) throw new SettingsError(cross.map((c) => ({ key: c.keys.join(" / "), error: c.error })));
      const r = await t.query("DELETE FROM system_settings WHERE key = ANY($1::text[]) RETURNING key", [keys]);
      if (r.rowCount) await audit(t, { actorType: "admin", actorId: actor, action: "admin.settings.reset", targetType: "settings", meta: { keys: r.rows.map((x) => x.key), before: Object.fromEntries(r.rows.map((x) => [x.key, before[x.key]])) } }, ctx);
      return { reset: r.rows.map((x) => x.key) };
    });
    invalidate();
    return res;
  }

  return { get, all, describe, update, reset, invalidate, definitions: DEFINITIONS };
}

module.exports = { createSettings, SettingsError, DEFINITIONS, validateValue, crossChecks };
