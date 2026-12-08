"use strict";
/* POST /api/library-list  {}  -> { configured, movies:[...], categories:[...], version }
   PUBLIC — no login, no cookie, no account. Every player (Single Player or Co-op) calls this to read the one
   central Movie Library. Read-only: this endpoint never writes anything. */
const mv = require("./_mv");
const store = require("./_store");

module.exports = mv.endpoint("libRead", async (req, res) => {
  if (!store.configured()) return mv.send(res, 200, { configured: false, movies: [], categories: [], version: 0 });
  let lib;
  try { lib = await store.getLibrary(); }
  catch (e) { return mv.send(res, 502, { error: "store_error", message: "Couldn't reach the library database. Try again shortly." }); }
  const categories = Array.from(new Set(lib.movies.map((m) => m.category).filter(Boolean))).sort();
  return mv.send(res, 200, { configured: true, movies: lib.movies, categories, version: lib.version });
});
