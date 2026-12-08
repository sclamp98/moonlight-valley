"use strict";
/* POST /api/admin-login  { password }  -> sets the mv_admin session cookie on success.
   Method, origin, content type, rate limit and error handling are in mv.endpoint (api/_mv.js). */
const mv = require("./_mv");
const admin = require("./_admin");

module.exports = mv.endpoint("adminLogin", async (req, res) => {
  const c = admin.cfg();
  if (!c) return mv.send(res, 503, { error: "not_configured", message: "Admin login isn't set up yet: the site owner must set MV_ADMIN_PASSWORD_HASH and MV_ADMIN_SESSION_SECRET (see MOVIE-LIBRARY-ADMIN-SETUP.md)." });
  const b = await mv.readJson(req);
  if (!b || typeof b.password !== "string" || !b.password) return mv.send(res, 400, { error: "bad_request", message: "Enter the admin password." });
  if (!admin.verifyPassword(b.password, c)) return mv.send(res, 401, { error: "forbidden", message: "Wrong password." });
  admin.setSessionCookie(res, admin.signSession(c.secret));
  return mv.send(res, 200, { ok: true });
});
