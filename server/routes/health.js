"use strict";
/* GET /api/v1/health — liveness + database reachability for uptime monitors and load balancers.
   Public and deliberately minimal: it never reveals versions, hostnames, schema state or which settings are missing. */
function register(route, { db }) {
  route("GET", "/health", {}, async (ctx) => {
    try { await db.query("SELECT 1"); } catch (e) { return ctx.send(503, { ok: false }); }
    return { ok: true };
  });
}
module.exports = { register };
