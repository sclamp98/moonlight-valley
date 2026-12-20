"use strict";
/* Administration API for: premium providers, authorizations, session pool, offerings, waiting queue, ads, users, analytics, system.
   All routes are admin-session + CSRF protected by the pipeline in app.js. */
const { check, isUuid } = require("../http/validate");
const { notFound, badRequest } = require("../http/errors");
const os = require("os");

function register(route, services) {
  const { providers, premium, ads, users, analytics, db, settings, config } = services;
  const A = { auth: "admin" };
  const uid = (ctx, n = "id") => { if (!isUuid(ctx.params[n])) throw notFound(); return ctx.params[n].toLowerCase(); };
  const slug = { type: "string", max: 40, re: /^[a-z0-9]+(-[a-z0-9]+)*$/, reMsg: "use lowercase letters, numbers and dashes" };
  const https = { type: "string", max: 500, re: /^https:\/\/[^\s]+$/, reMsg: "must be a full https:// address", nullable: true };
  const req = (spec, keys) => Object.fromEntries(Object.entries(spec).map(([k, r]) => [k, keys.includes(k) ? { ...r, required: true } : r]));

  /* ---- providers ---- */
  const PROV = { slug, name: { type: "string", min: 1, max: 80 }, kind: { type: "enum", values: ["landing", "test"] }, landingUrl: https, description: { type: "string", max: 2000 }, status: { type: "enum", values: ["draft", "active", "suspended", "retired"] }, apiSecret: { type: "string", max: 500, nullable: true, trim: false } };
  route("GET", "/admin/providers", A, async () => ({ providers: await providers.listProviders() }));
  route("POST", "/admin/providers", A, async (ctx) => ({ provider: await providers.createProvider(check(await ctx.json(8192), req(PROV, ["slug", "name", "kind"])), ctx) }));
  route("PUT", "/admin/providers/:id", A, async (ctx) => ({ provider: await providers.updateProvider(uid(ctx), check(await ctx.json(8192), PROV), ctx) }));
  route("DELETE", "/admin/providers/:id", A, async (ctx) => { await providers.deleteProvider(uid(ctx), ctx); return { ok: true }; });

  const AUTH = { providerId: { type: "uuid" }, basis: { type: "enum", values: ["license_agreement", "partner_api", "owned_content", "written_permission"] }, reference: { type: "string", min: 3, max: 500 }, maxConcurrent: { type: "int", min: 1, max: 1000 }, validFrom: { type: "string", max: 40, re: /^\d{4}-\d{2}-\d{2}/ }, validUntil: { type: "string", max: 40, re: /^\d{4}-\d{2}-\d{2}/, nullable: true } };
  route("GET", "/admin/authorizations", A, async (ctx) => ({ authorizations: await providers.listAuthorizations(ctx.query.providerId && isUuid(ctx.query.providerId) ? ctx.query.providerId : null) }));
  route("POST", "/admin/authorizations", A, async (ctx) => ({ id: await providers.createAuthorization(check(await ctx.json(8192), req(AUTH, ["providerId", "basis", "reference", "maxConcurrent"])), ctx) }));
  route("PUT", "/admin/authorizations/:id", A, async (ctx) => { const { providerId, basis, validFrom, ...rest } = AUTH; await providers.updateAuthorization(uid(ctx), check(await ctx.json(8192), rest), ctx); return { ok: true }; });
  route("POST", "/admin/authorizations/:id/status", A, async (ctx) => { await providers.setAuthorizationStatus(uid(ctx), check(await ctx.json(1024), { status: { type: "enum", values: ["approved", "revoked"], required: true } }).status, ctx); return { ok: true }; });

  /* ---- pool, queue ---- */
  const SLOT = { label: { type: "string", min: 1, max: 60 }, providerId: { type: "uuid" }, authorizationId: { type: "uuid", nullable: true }, enabled: { type: "bool" } };
  route("GET", "/admin/premium", A, async () => premium.adminSnapshot());
  route("POST", "/admin/slots", A, async (ctx) => ({ id: await providers.createSlot(check(await ctx.json(4096), req(SLOT, ["label", "providerId"])), ctx) }));
  route("PUT", "/admin/slots/:id", A, async (ctx) => { const { providerId, ...rest } = SLOT; await providers.setSlot(uid(ctx), check(await ctx.json(4096), rest), ctx); return { ok: true }; });
  route("DELETE", "/admin/slots/:id", A, async (ctx) => { await providers.deleteSlot(uid(ctx), ctx); return { ok: true }; });
  route("POST", "/admin/reservations/:id/end", A, async (ctx) => { if (!(await premium.adminEnd(uid(ctx), ctx))) throw notFound(); return { ok: true }; });
  route("POST", "/admin/queue/clear", A, async (ctx) => ({ ok: true, removed: await premium.adminClearQueue(ctx) }));

  const OFFER = { providerId: { type: "uuid" }, title: { type: "string", min: 1, max: 120 }, description: { type: "string", max: 2000 }, landingUrl: https, active: { type: "bool" }, sortOrder: { type: "int", min: -1000, max: 1000 } };
  route("GET", "/admin/offerings", A, async () => ({ offerings: await providers.listOfferings(false) }));
  route("POST", "/admin/offerings", A, async (ctx) => ({ id: await providers.createOffering(check(await ctx.json(8192), req(OFFER, ["providerId", "title"])), ctx) }));
  route("PUT", "/admin/offerings/:id", A, async (ctx) => { const { providerId, ...rest } = OFFER; await providers.updateOffering(uid(ctx), check(await ctx.json(8192), rest), ctx); return { ok: true }; });
  route("DELETE", "/admin/offerings/:id", A, async (ctx) => { await providers.deleteOffering(uid(ctx), ctx); return { ok: true }; });

  /* ---- advertising ---- */
  const ADP = { slug, name: { type: "string", min: 1, max: 80 }, kind: { type: "enum", values: ["test", "ssv_hmac"] }, enabled: { type: "bool" }, config: { type: "object" } };
  const adConfig = (v) => { if (v.config !== undefined) { const c = v.config; if (!c || typeof c !== "object" || Array.isArray(c) || JSON.stringify(c).length > 2000) throw badRequest("config must be a small object."); if (c.minWatchS !== undefined && !(Number.isInteger(c.minWatchS) && c.minWatchS >= 0 && c.minWatchS <= 300)) throw badRequest("minWatchS must be 0-300."); } return v; };
  const adBody = async (ctx, keys, rawKeys) => { const raw = await ctx.json(8192); const { config, ...rest } = raw; const spec = { ...ADP }; delete spec.config; const v = check(raw, req(spec, keys)); if (raw.config !== undefined) v.config = raw.config; return adConfig(v); };
  route("GET", "/admin/ads/providers", A, async () => ({ providers: await ads.list() }));
  route("POST", "/admin/ads/providers", A, async (ctx) => ads.create(await adBody(ctx, ["slug", "name", "kind"]), ctx));
  route("PUT", "/admin/ads/providers/:id", A, async (ctx) => ({ provider: await ads.update(uid(ctx), await adBody(ctx, []), ctx) }));
  route("POST", "/admin/ads/providers/:id/rotate-secret", A, async (ctx) => ads.rotateSecret(uid(ctx), ctx));
  route("DELETE", "/admin/ads/providers/:id", A, async (ctx) => { await ads.remove(uid(ctx), ctx); return { ok: true }; });
  route("GET", "/admin/ads/stats", A, async () => ads.stats());

  /* ---- users ---- */
  route("GET", "/admin/users", A, async (ctx) => users.adminList(ctx.query));
  route("GET", "/admin/users/:id", A, async (ctx) => { const d = await users.adminDetail(uid(ctx)); if (!d) throw notFound(); return d; });
  route("POST", "/admin/users/:id/status", A, async (ctx) => { const v = check(await ctx.json(2048), { status: { type: "enum", values: ["active", "suspended"], required: true }, reason: { type: "string", max: 200 } }); if (!(await users.adminSetStatus(uid(ctx), v.status, v.reason, ctx))) throw notFound(); return { ok: true }; });
  route("POST", "/admin/users/:id/verify-email", A, async (ctx) => { if (!(await users.adminVerify(uid(ctx), ctx))) throw notFound(); return { ok: true }; });
  route("POST", "/admin/users/:id/revoke-sessions", A, async (ctx) => ({ ok: true, revoked: await users.adminRevokeSessions(uid(ctx), ctx) }));

  /* ---- analytics + overview ---- */
  route("GET", "/admin/analytics", A, async (ctx) => analytics.report(ctx.query.days));
  route("GET", "/admin/overview", A, async () => {
    const [counts, snap] = await Promise.all([
      db.one(`SELECT (SELECT count(*)::int FROM users WHERE status = 'active') AS users, (SELECT count(*)::int FROM users WHERE created_at > now() - interval '7 days') AS new_users_7d,
                     (SELECT count(*)::int FROM movies WHERE status = 'published') AS movies_published, (SELECT count(*)::int FROM movies WHERE status = 'draft') AS movies_draft,
                     (SELECT count(*)::int FROM ad_sessions WHERE state = 'completed' AND completed_at > now() - interval '24 hours') AS ads_verified_24h,
                     (SELECT count(*)::int FROM ad_sessions WHERE state IN ('failed','expired','rejected') AND issued_at > now() - interval '24 hours') AS ads_failed_24h,
                     (SELECT count(*)::int FROM analytics_events WHERE type = 'library.play' AND ts > now() - interval '24 hours') AS plays_24h`),
      premium.adminSnapshot(),
    ]);
    const activity = await db.rows("SELECT at, actor_type, action, outcome FROM audit_logs ORDER BY id DESC LIMIT 12");
    return { counts, premium: { capacity: snap.capacity, queueLength: snap.queue.length, active: snap.slots.filter((s) => s.reservation_state === "active").length }, activity };
  });

  /* ---- system / operations ---- */
  route("GET", "/admin/system/status", A, async () => {
    const t0 = Date.now(); await db.one("SELECT 1 AS ok"); const dbMs = Date.now() - t0;
    const [mig, jobs, backups, outbox, uploads, st] = await Promise.all([
      db.maybeOne("SELECT max(version) AS v, count(*)::int AS n FROM schema_migrations"),
      db.rows("SELECT DISTINCT ON (job) job, started_at, finished_at, ok, error, result FROM job_runs ORDER BY job, started_at DESC"),
      db.rows("SELECT kind, started_at, finished_at, ok, file_name, size_bytes, sha256, note FROM backup_log ORDER BY id DESC LIMIT 10"),
      db.one("SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending, count(*) FILTER (WHERE status = 'failed')::int AS failed FROM email_outbox"),
      db.one("SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending FROM assets"),
      services.installState.check({ fresh: true }),
    ]);
    const lastMaint = jobs.find((j) => j.job === "maintenance");
    const stale = !lastMaint || (Date.now() - new Date(lastMaint.started_at).getTime() > 3 * 3600e3);
    return {
      database: { ok: true, latencyMs: dbMs, migration: mig && mig.v, migrations: mig && mig.n, installState: st.state },
      runtime: { node: process.version, uptimeS: Math.round(process.uptime()), memoryMb: Math.round(process.memoryUsage().rss / 1048576), host: os.hostname() },
      integrations: { r2: services.r2.configured, ably: services.ably.configured, google: services.google.configured, mail: services.mailer.mode },
      jobs, maintenanceStale: stale, backups, backupStale: !backups.some((b) => b.kind === "backup" && b.ok && Date.now() - new Date(b.started_at).getTime() < 8 * 86400e3),
      outbox, pendingUploads: uploads.pending,
      warnings: [].concat(stale ? ["Maintenance has not run in the last 3 hours (schedule /api/v1/jobs/maintenance or run the Node host)."] : [], config.isProduction && !services.r2.configured ? ["R2 storage is not configured."] : []),
    };
  });
  route("GET", "/admin/system/outbox", A, async () => ({ mode: services.mailer.mode, mail: await db.rows(`SELECT id, to_email, subject, status, attempts, created_at${config.isProduction ? "" : ", body"} FROM email_outbox ORDER BY id DESC LIMIT 30`) }));
}
module.exports = { register };
