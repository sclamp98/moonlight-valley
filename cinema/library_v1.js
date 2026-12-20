"use strict";
/* Moonlight Valley — OPTIONAL bridge from the game's Cinema library to the new /api/v1 backend.
   DORMANT BY DEFAULT. Two independent switches must BOTH be on, and until then this file makes no network request at all:
     1. the site owner sets   window.CINEMA_CONFIG.v1Library = true   (cinema/config.js), and
     2. the server flag "flags.library_backend" = "v1" (Admin dashboard → Security and System Settings), exposed by GET /api/v1/config.
   Anything unexpected (flag off, server down, bad data, zero usable movies) returns null, and the caller falls back to the
   existing api/library-list path, so enabling the flag can never leave the game without a library. */
const CinemaLibraryV1 = (() => {
  const ID_RE = /^[A-Za-z0-9_-]{1,40}$/, YT = /^[A-Za-z0-9_-]{11}$/, DRIVE = /^[A-Za-z0-9_-]{15,100}$/, URL_OK = /^https:\/\/[^\s"'<>]{1,900}$/;
  const enabledByConfig = () => !!(window.CINEMA_CONFIG && window.CINEMA_CONFIG.v1Library === true);
  const clean = (s, n) => (typeof s === "string" ? s.replace(/[\u0000-\u001f]/g, "").trim().slice(0, n) : "");
  const get = async (path) => { const r = await fetch("/api/v1" + path, { cache: "no-store", credentials: "omit" }); if (!r.ok) throw new Error("v1 " + r.status); return r.json(); };

  /** Map one /api/v1/library movie to the record shape the existing Cinema UI already understands (or null). */
  function toLegacy(m, genreNames) {
    if (!m || !m.source) return null;
    const provider = m.source.type, ref = String(m.source.ref || "");
    if (!(provider === "youtube" ? YT.test(ref) : provider === "gdrive" ? DRIVE.test(ref) : provider === "direct" ? URL_OK.test(ref) : false)) return null;
    // Legacy ids are 1-40 chars of [A-Za-z0-9_-]; a v1 id is a UUID (36 chars incl. dashes), which already fits.
    if (!ID_RE.test(m.id || "")) return null;
    const title = clean(m.title, 160); if (!title) return null;
    const t = Date.now(); const sub = (m.subtitles || []).find((s) => s.default && URL_OK.test(s.url || "")) || (m.subtitles || []).find((s) => URL_OK.test(s.url || ""));
    return {
      id: m.id, provider, videoId: ref, title, desc: clean(m.description, 2000),
      category: (m.genres && m.genres[0] && genreNames[m.genres[0]]) || "Uncategorized",
      year: Number.isInteger(m.year) ? m.year : null, poster: m.posterUrl && URL_OK.test(m.posterUrl) ? m.posterUrl : "",
      durationSec: Number.isInteger(m.runtimeMin) ? m.runtimeMin * 60 : 0,
      subtitle: sub ? { kind: "url", url: sub.url, lang: clean(sub.lang, 20) || "und", label: clean(sub.label, 60) || "Subtitles", enabled: true } : null,
      createdAt: t, updatedAt: t,
    };
  }

  /** Resolves to { configured, movies, categories, version } in the legacy response shape, or null (= use the old path). */
  async function fetchIfEnabled() {
    if (!enabledByConfig()) return null;
    try {
      const cfg = await get("/config"); if (!cfg || cfg.libraryBackend !== "v1") return null;
      const cat = await get("/library"); const names = Object.fromEntries((cat.genres || []).map((g) => [g.slug, g.name]));
      const movies = (cat.movies || []).map((m) => toLegacy(m, names)).filter(Boolean);
      if (!movies.length && (cat.movies || []).length) return null;                         // had data but none usable: don't blank the game
      return { configured: true, movies, categories: Array.from(new Set(movies.map((m) => m.category))).sort(), version: Date.now() };
    } catch (e) { return null; }
  }
  return { fetchIfEnabled, toLegacy };
})();
