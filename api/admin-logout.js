"use strict";
/* POST /api/admin-logout  {}  -> clears the mv_admin session cookie. Always 200 (logging out twice is fine). */
const mv = require("./_mv");
const admin = require("./_admin");

module.exports = mv.endpoint("adminLogout", async (req, res) => { admin.clearSessionCookie(res); return mv.send(res, 200, { ok: true }); });
