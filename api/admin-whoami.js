"use strict";
/* POST /api/admin-whoami  {}  -> { admin: true|false }.  Lets the UI restore the Admin Dashboard after a page
   reload (the session cookie already proves it; this just lets client-side code ask). Never used to GRANT
   anything by itself — every admin-only endpoint re-checks the cookie on its own. */
const mv = require("./_mv");
const admin = require("./_admin");

module.exports = mv.endpoint("libRead", async (req, res) => mv.send(res, 200, { admin: admin.isAdmin(req) }));
