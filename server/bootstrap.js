"use strict";
/* Builds the one shared app instance from process.env, lazily, so a serverless cold start only pays for it once and a
   misconfigured environment degrades to a clean 503 instead of crashing at import time. */
const { load } = require("./config");
const { createDb } = require("./db/pool");
const { createApp } = require("./app");

let singleton = null;

function getApp(env = process.env, log = console) {
  if (singleton) return singleton;
  const config = load(env);
  // With an unusable config there is no database to open; the app answers every request with a generic 503.
  const db = config.ok ? createDb({ connectionString: config.databaseUrl, max: config.dbPoolMax, log }) : { query: async () => { throw new Error("no database"); }, rows: async () => [], maybeOne: async () => null, one: async () => null, tx: async () => null, close: async () => {} };
  singleton = createApp({ config, db, log });
  return singleton;
}
function resetApp() { singleton = null; }

module.exports = { getApp, resetApp };
