"use strict";
/* POST /api/library-save  { movie }  -> { ok, movie, version }
   ADMIN ONLY, enforced here on the server (admin.isAdmin(req)) — never by trusting anything the frontend sends.
   Upserts: movie.id matching an existing record edits it; anything else (missing/unknown id) creates a new one
   with a fresh server-issued id. Every field is re-validated server-side (CinemaCore.validateAdminMovie) —
   a crafted request cannot smuggle in an oversized poster, a non-https subtitle URL, or a bad provider id. */
const mv = require("./_mv");
const admin = require("./_admin");
const store = require("./_store");
const Core = require("../cinema/core.js");

module.exports = mv.endpoint("libWrite", async (req, res) => {
  if (!admin.isAdmin(req)) return mv.send(res, 403, { error: "forbidden", message: "Admin sign-in required." });
  if (!store.configured()) return mv.send(res, 503, { error: "not_configured", message: "The library database isn't set up yet (see MOVIE-LIBRARY-ADMIN-SETUP.md)." });
  const b = await mv.readJson(req, 900000);     // room for a base64 poster + a converted subtitle file
  if (!b || !b.movie || typeof b.movie !== "object") return mv.send(res, 400, { error: "bad_request", message: "Missing movie data." });

  let lib;
  try { lib = await store.getLibrary(); }
  catch (e) { return mv.send(res, 502, { error: "store_error", message: "Couldn't reach the library database. Try again shortly." }); }

  const now = Date.now();
  const incoming = Object.assign({}, b.movie);
  const existingIdx = typeof incoming.id === "string" ? lib.movies.findIndex((m) => m.id === incoming.id) : -1;
  const existing = existingIdx >= 0 ? lib.movies[existingIdx] : null;
  incoming.id = existing ? existing.id : Core.randomId();
  incoming.createdAt = existing ? existing.createdAt : now;
  incoming.updatedAt = now;

  const movie = Core.validateAdminMovie(incoming);
  if (!movie) return mv.send(res, 400, { error: "invalid", message: "Couldn't save that movie — check the title, video link, poster and subtitle." });

  if (existing) lib.movies[existingIdx] = movie; else lib.movies.push(movie);
  lib.version = (Number.isInteger(lib.version) ? lib.version : 0) + 1;
  try { await store.saveLibrary(lib); }
  catch (e) { return mv.send(res, 502, { error: "store_error", message: "Couldn't save to the library database. Try again shortly." }); }
  store.pingLibraryChange(lib.version).catch(() => {});
  return mv.send(res, 200, { ok: true, movie, version: lib.version });
});
