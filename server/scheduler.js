"use strict";
/* In-process scheduler for hosts that keep a long-running Node process (not used on Vercel, which calls
   /api/v1/jobs/maintenance from Vercel Cron instead). Overlap-safe: the job itself takes an advisory lock. */
const maintenance = require("./maintenance");

function startScheduler({ services, intervalSec = 60, log = console }) {
  let stopped = false, running = false;
  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try { await maintenance.run(services); } catch (e) { log.error("[mv-v1] maintenance failed:", String(e && e.message).slice(0, 160)); } finally { running = false; }
  };
  const t = setInterval(tick, intervalSec * 1000); t.unref();
  setTimeout(tick, 2000).unref();
  return { stop() { stopped = true; clearInterval(t); } };
}
module.exports = { startScheduler };
