"use strict";
/* POST /api/library-delete  { id }  -> { ok, version }
   ADMIN ONLY, enforced here on the server. Idempotent: deleting an id that's already gone still returns ok. */
const mv = require("./_mv");
const admin = require("./_admin");
const store = require("./_store");

module.exports = mv.endpoint("libWrite", async (req, res) => {
  if (!admin.isAdmin(req)) return mv.send(res, 403, { error: "forbidden", message: "Admin sign-in required." });
  if (!store.configured()) return mv.send(res, 503, { error: "not_configured", message: "The library database isn't set up yet." });
  const b = await mv.readJson(req);
  const id = b && typeof b.id === "string" ? b.id : "";
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) return mv.send(res, 400, { error: "bad_request", message: "Missing movie id." });

  let lib;
  try { lib = await store.getLibrary(); }
  catch (e) { return mv.send(res, 502, { error: "store_error", message: "Couldn't reach the library database." }); }
  const i = lib.movies.findIndex((m) => m.id === id);
  if (i < 0) return mv.send(res, 200, { ok: true, version: lib.version });
  lib.movies.splice(i, 1);
  lib.version = (Number.isInteger(lib.version) ? lib.version : 0) + 1;
  try { await store.saveLibrary(lib); }
  catch (e) { return mv.send(res, 502, { error: "store_error", message: "Couldn't save to the library database." }); }
  store.pingLibraryChange(lib.version).catch(() => {});
  return mv.send(res, 200, { ok: true, version: lib.version });
});
