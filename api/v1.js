"use strict";
/* Single Vercel Function for every /api/v1/* request (vercel.json rewrites /api/v1/:path* to this file; the request
   URL is preserved, so the app routes on the original path). All logic is in ../server and is host-independent. */
module.exports = require("../server/adapters/vercel.js");
