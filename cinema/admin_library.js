"use strict";
/* ==========================================================
   Moonlight Valley — Movie Library (single Admin-controlled central library).

   Supersedes the earlier per-player "My Library / Room Library" feature (cinema/library.js,
   cinema/library_ui.js — no longer loaded, see index.html): this spec asked for ONE shared library for the
   whole game, managed only by one Admin account, with every other player (Single Player or Co-op, no account,
   no login) getting read-only browse + play access. Those two old files are left in the repository only because
   deleting files isn't something a file-diff zip can express — delete them when applying this update (see
   MOVIE-LIBRARY-ADMIN-CHANGES-README.md).

   Storage: a central database (api/_store.js, Vercel KV / Upstash Redis), not localStorage — every device and
   every player (logged in or not) reads the exact same collection. Mutations (add/edit/delete) go through
   api/library-save.js / api/library-delete.js, which re-check the Admin session cookie server-side on every
   call — this module's isAdmin flag is for the UI only, never trusted as authorization (see those files).

   Live updates: a SUBSCRIBE-ONLY Ably connection to channel "mv:library" (api/library-token.js), independent of
   the co-op link — it exists for Single Player too. On a "lib" message the module refetches /api/library-list;
   it never trusts the push's own payload as library content (see api/_store.js's pingLibraryChange comment).
   If Ably isn't configured, or the SDK can't load, the library still works — it just isn't LIVE until the next
   time it's opened (an honest "where supported" degrade, same spirit as every other best-effort thing in
   README-MIGRATION.md).

   "Continue Watching" progress is kept 100% local (localStorage, keyed by provider+videoId) — it's personal
   viewing history, not library content, so it was never part of what needed a central database.
   ========================================================== */
const CinemaAdminLibrary = (() => {
  const C = CinemaCore;
  const now = () => Date.now();

  function apiBase() { return String((window.CINEMA_CONFIG || {}).apiBase || "/api").replace(/\/+$/, ""); }
  async function api(path, body, { withCookies = false } = {}) {
    let r;
    try { r = await fetch(`${apiBase()}/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}), cache: "no-store", credentials: withCookies ? "same-origin" : "omit" }); }
    catch (e) { throw new Error("Couldn't reach the library server. Check your internet connection."); }
    let j = null; try { j = await r.json(); } catch (e) { /* not JSON */ }
    if (!r.ok) { const err = new Error((j && j.message) || `The library server had a problem (HTTP ${r.status}).`); err.status = r.status; err.code = j && j.error; throw err; }
    return j;
  }

  /* ---------- local-only: progress + a tiny cache so the grid isn't empty while the first fetch is in flight ---------- */
  function loadObj(key) { try { const raw = localStorage.getItem(key); const o = raw && JSON.parse(raw); return o && typeof o === "object" && !Array.isArray(o) ? o : {}; } catch (e) { return {}; } }
  function persist(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* ignore */ } }

  function search(list, q) {
    q = String(q || "").trim().toLowerCase(); if (!q) return list.slice();
    return list.filter((m) => (m.title + " " + m.category + " " + (m.desc || "") + " " + (m.year || "")).toLowerCase().includes(q));
  }
  function sortList(list, mode) {
    const out = list.slice();
    if (mode === "title") out.sort((a, b) => a.title.localeCompare(b.title));
    else out.sort((a, b) => b.updatedAt - a.updatedAt);
    return out;
  }
  const sourceUrl = (m) => m.provider === "youtube" ? "https://www.youtube.com/watch?v=" + m.videoId : m.provider === "gdrive" ? "https://drive.google.com/file/d/" + m.videoId + "/view" : m.videoId;

  class Store {
    constructor({ notify }) {
      this.notify = notify || (() => {});
      this.movies = loadObj("mv.adminlib.cache.v1").movies || [];   // last-known copy only, so the grid has something to show instantly
      this.categories = []; this.version = 0; this.configured = true;
      this.isAdmin = false; this.loaded = false; this.progress = loadObj("mv.adminlib.progress.v1");
      this.listeners = new Set(); this._abRt = null; this._abToken = null;
    }
    onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
    _changed() { for (const f of this.listeners) { try { f(); } catch (e) { console.error(e); } } }
    _cache() { persist("mv.adminlib.cache.v1", { movies: this.movies }); }

    /* ---------- reading ---------- */
    async refresh() {
      let r; try { r = ((typeof CinemaLibraryV1 !== "undefined") && await CinemaLibraryV1.fetchIfEnabled()) || await api("library-list", {}); } catch (e) { this.notify(e.message); return false; }   // v1 bridge: dormant unless CINEMA_CONFIG.v1Library AND the server flag are on
      this.configured = r.configured !== false; this.movies = Array.isArray(r.movies) ? r.movies : [];
      this.categories = Array.isArray(r.categories) ? r.categories : []; this.version = r.version || 0; this.loaded = true;
      this._cache(); this._changed(); return true;
    }
    async whoami() {
      try { const r = await api("admin-whoami", {}, { withCookies: true }); this.isAdmin = !!r.admin; } catch (e) { this.isAdmin = false; } this._changed();
    }
    list({ query, category, sort } = {}) {
      let out = this.movies.slice();
      if (category) out = out.filter((m) => m.category === category);
      if (query) out = search(out, query);
      return sortList(out, sort || "recent");
    }
    get(id) { return this.movies.find((m) => m.id === id) || null; }
    recentlyAdded(n) { return sortList(this.movies, "recent").slice(0, n || 10); }
    findByVideo(provider, videoId) { const m = this.movies.find((x) => x.provider === provider && x.videoId === videoId); return m ? { movie: m } : null; }
    _progKey(m) { return m.provider + "|" + m.videoId; }
    getProgress(m) { const p = this.progress[this._progKey(m)]; return p && p.dur > 0 ? { pos: p.pos, dur: p.dur } : null; }
    continueWatching(n) {
      const out = [];
      for (const m of this.movies) { const p = this.progress[this._progKey(m)]; if (p && p.dur > 0 && p.pos > 5 && p.pos < p.dur * 0.96) out.push({ m, pos: p.pos, dur: p.dur, at: p.updatedAt }); }
      out.sort((a, b) => b.at - a.at);
      return out.slice(0, n || 8);
    }
    saveProgress(m, pos, dur) { if (!(dur > 0)) return; this.progress[this._progKey(m)] = { pos: Math.max(0, Math.min(pos, dur)), dur, updatedAt: now() }; persist("mv.adminlib.progress.v1", this.progress); }

    /* ---------- admin auth ---------- */
    async login(password) {
      try { await api("admin-login", { password }, { withCookies: true }); } catch (e) { return { ok: false, error: e.message }; }
      this.isAdmin = true; this._changed(); return { ok: true };
    }
    async logout() { try { await api("admin-logout", {}, { withCookies: true }); } catch (e) { /* ignore */ } this.isAdmin = false; this._changed(); }

    /* ---------- admin writes (server re-checks the session on every one of these) ---------- */
    async saveMovie(data) {
      try { const r = await api("library-save", { movie: data }, { withCookies: true });
        const i = this.movies.findIndex((m) => m.id === r.movie.id); if (i < 0) this.movies.push(r.movie); else this.movies[i] = r.movie;
        this.version = r.version; this._cache(); this._changed(); return { ok: true, movie: r.movie };
      } catch (e) { if (e.status === 403) this.isAdmin = false; return { ok: false, error: e.message }; }
    }
    async deleteMovie(id) {
      try { const r = await api("library-delete", { id }, { withCookies: true });
        const i = this.movies.findIndex((m) => m.id === id); if (i >= 0) this.movies.splice(i, 1);
        this.version = r.version; this._cache(); this._changed(); return { ok: true };
      } catch (e) { if (e.status === 403) this.isAdmin = false; return { ok: false, error: e.message }; }
    }

    /* ---------- live updates (subscribe-only; best-effort — see the file header) ---------- */
    async startLive() {
      if (this._abRt) return;
      let tok; try { tok = await api("library-token", {}); } catch (e) { return; }
      if (!tok || !tok.ok) return;
      try { await loadAblySdk(); } catch (e) { return; }
      const Ably = window.Ably;
      const rt = (this._abRt = new Ably.Realtime({ authCallback: (tp, cb) => this._refreshLibToken().then((t) => cb(null, t), (e) => cb({ message: e.message, code: 40101 })) }));
      this._tokCache = tok;
      const chan = rt.channels.get("mv:library");
      chan.subscribe("lib", () => { this.refresh(); });     // the message's own payload is never trusted as data — see file header
      chan.attach(() => {});                                // explicit attach (safe/idempotent with the real SDK too — cinema/relay.js already relies on the same call)
    }
    async _refreshLibToken() { const t = await api("library-token", {}); this._tokCache = t; return t; }
    stopLive() { if (this._abRt) { try { this._abRt.close(); } catch (e) { /* ignore */ } this._abRt = null; } }
  }

  let sdkP = null;
  function loadAblySdk() {
    if (window.Ably && window.Ably.Realtime) return Promise.resolve();
    if (sdkP) return sdkP;
    sdkP = new Promise((resolve, reject) => {
      const s = document.createElement("script"), t = setTimeout(() => { sdkP = null; s.remove(); reject(new Error("timeout")); }, 15000);
      s.src = (window.CINEMA_CONFIG || {}).ablySdkUrl || "cinema/vendor/ably.min.js"; s.async = true;
      s.onload = () => { clearTimeout(t); window.Ably && window.Ably.Realtime ? resolve() : reject(new Error("unusable")); };
      s.onerror = () => { clearTimeout(t); sdkP = null; s.remove(); reject(new Error("blocked")); };
      document.head.appendChild(s);
    });
    return sdkP;
  }

  const api_ = { Store, search, sortList, sourceUrl };
  if (typeof module !== "undefined" && module.exports) module.exports = api_;
  return api_;
})();
