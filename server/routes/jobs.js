"use strict";
/* GET|POST /jobs/maintenance — scheduler entry point, authenticated with `Authorization: Bearer <CRON_SECRET>`
   (Vercel Cron sends exactly that header when CRON_SECRET is set). Idempotent; delivery may be skipped or duplicated. */
const maintenance = require("../maintenance");
function register(route, services) {
  const handler = async () => { const r = await maintenance.run(services); return { ok: !r.failed, ...r }; };
  route("GET", "/jobs/maintenance", { auth: "cron" }, handler);
  route("POST", "/jobs/maintenance", { auth: "cron" }, handler);
}
module.exports = { register };
