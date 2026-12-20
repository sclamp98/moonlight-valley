"use strict";
/* Vercel adapter: the ONLY Vercel-specific file. It hands (req, res) to the portable app. Everything else in server/
   is plain Node.js and also runs from server/adapters/node.js on any other host. */
const { getApp } = require("../bootstrap");
module.exports = async function handler(req, res) { return getApp().handle(req, res); };
