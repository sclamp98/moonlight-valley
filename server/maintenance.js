"use strict";
/* Housekeeping and background work. Safe to run at any time, by any number of instances, any number of times (idempotent).

   Correctness of the product NEVER depends on this running: expiry is evaluated lazily on every read. This keeps tables small and
   makes expiry/promotion/mail prompt for people who stopped polling. A scheduler (in-process timer on a Node host, or a cron call
   on any host) invokes it; a transaction-scoped try-lock makes overlapping runs skip instead of pile up. Each step is isolated:
   one failing step is reported and does not stop the others. Every run is recorded in job_runs for the dashboard. */
async function run(services) {
  const db = services.db || services;                                  // (older callers passed just the db)
  const stepsList = [];
  return db.tx(async (lock) => {
    const got = await lock.one("SELECT pg_try_advisory_xact_lock(hashtext('mv_maintenance')) AS ok");
    if (!got.ok) return { skipped: true };
    const started = Date.now(); const out = { skipped: false, steps: {} };
    const step = async (name, fn) => { try { out.steps[name] = await fn(); } catch (e) { out.steps[name] = { error: String(e && e.message || e).slice(0, 160) }; out.failed = true; try { (services.log || console).error("[mv-maint] step failed:", name, String(e && e.message).slice(0, 160)); } catch (x) { /* ignore */ } } };

    await step("purge", async () => {
      const a = await db.query("DELETE FROM admin_sessions WHERE (expires_at < now() - interval '7 days') OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '7 days')");
      const l = await db.query("DELETE FROM rate_limits WHERE updated_at < now() - interval '1 day'");
      const u = await db.query("DELETE FROM user_sessions WHERE (expires_at < now() - interval '7 days') OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '7 days')");
      const k = await db.query("DELETE FROM user_tokens WHERE expires_at < now() - interval '7 days'");
      const c = await db.query("DELETE FROM user_ad_credits WHERE expires_at < now()");
      const m = await db.query("DELETE FROM email_outbox WHERE status = 'sent' AND sent_at < now() - interval '30 days'");
      out.adminSessionsPurged = a.rowCount; out.rateLimitRowsPurged = l.rowCount;
      return { adminSessions: a.rowCount, rateLimits: l.rowCount, userSessions: u.rowCount, tokens: k.rowCount, credits: c.rowCount, mail: m.rowCount };
    });
    if (services.premium) await step("premium", async () => { await services.premium.tick({ force: true }); return { ok: true }; });
    if (services.analytics) await step("analytics", async () => ({ rollup: await services.analytics.rollup(3), purged: await services.analytics.purge(await services.settings.get("analytics.retention_days")) }));
    if (services.library) await step("assets", () => services.library.sweepAssets());
    if (services.mailer) await step("mail", () => services.mailer.drain());
    out.ms = Date.now() - started;
    try { await db.query("INSERT INTO job_runs (job, started_at, finished_at, ok, result) VALUES ('maintenance', now() - make_interval(secs => $1::double precision), now(), $2, $3::jsonb)", [out.ms / 1000, !out.failed, JSON.stringify(out.steps)]); await db.query("DELETE FROM job_runs WHERE started_at < now() - interval '30 days'"); } catch (e) { /* the log is best effort */ }
    return out;
  }, { timeoutMs: 120000 });
}
module.exports = { run };
