"use strict";
/* System settings (premium timings, admin security limits).
     GET  /admin/settings          every definition with its effective value and whether it is overridden
     PUT  /admin/settings          { values: { "premium.capacity": 5, ... } }  atomic, validated, audited
     POST /admin/settings/reset    { keys: [...] }   return settings to their defaults */
const { badRequest, invalid } = require("../http/errors");
const { SettingsError } = require("../services/settings");

function register(route, { settings }) {
  const wrap = async (fn) => { try { return await fn(); } catch (e) { if (e instanceof SettingsError) throw invalid(e.details); throw e; } };

  route("GET", "/admin/settings", { auth: "admin" }, async () => ({
    settings: (await settings.describe()).map((s) => ({ key: s.key, group: s.group, type: s.type, label: s.label || s.key, description: s.description || "", unit: s.unit || null, min: s.min == null ? null : s.min, max: s.max == null ? null : s.max, values: s.values || null, default: s.default, value: s.value, overridden: s.overridden, updatedAt: s.updatedAt, updatedBy: s.updatedBy })),
  }));

  route("PUT", "/admin/settings", { auth: "admin" }, async (ctx) => {
    const b = await ctx.json(16 * 1024);
    if (!b.values || typeof b.values !== "object" || Array.isArray(b.values)) throw badRequest("Send { values: { key: value } }.");
    const r = await wrap(() => settings.update(b.values, { actor: ctx.admin.email, ctx }));
    return { ok: true, changed: r.changes };
  });

  route("POST", "/admin/settings/reset", { auth: "admin" }, async (ctx) => {
    const b = await ctx.json(16 * 1024);
    if (!Array.isArray(b.keys)) throw badRequest("Send { keys: [...] }.");
    const r = await wrap(() => settings.reset(b.keys, { actor: ctx.admin.email, ctx }));
    return { ok: true, reset: r.reset };
  });
}

module.exports = { register };
