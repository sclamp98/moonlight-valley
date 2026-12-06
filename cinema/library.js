"use strict";
/* ==========================================================
   Moonlight Valley — Cinema Library: data, storage and room-sync (no DOM — see cinema/library_ui.js).

   Two collections, same movie shape ({id, provider, videoId, title, desc, category, year, poster,
   durationSec, subtitle, addedBy, addedByName, createdAt, updatedAt, scope}):
     "mine"  — personal. Lives in this browser only, never sent anywhere. May have a data: poster
               (an uploaded image, resized/compressed — see library_ui.js resizeImage) and an uploaded
               subtitle FILE (subtitle.kind === "file", the converted WebVTT text stored inline).
     "room"  — shared with whoever is linked in co-op right now, over the SAME existing link the cinema
               session already uses for cin:state / chat / pos (Ably relay in production, the direct
               WebRTC link on localhost — see README-MIGRATION.md "Design: no database"). No server, no
               new backend: this reuses the existing architecture. Every room movie is passed through
               CinemaCore.validateLibMovie, which is strict about what may cross the wire: an uploaded
               poster/subtitle FILE never leaves this browser (dropped to "" / null), only a poster/
               subtitle URL is shared, and everything is size- and shape-checked — never trust the wire.

   Messages on the link (all re-validated on receipt, never trusted):
     lib:add    {movie}           a Room Library movie was added or edited                         both
     lib:remove {id}              a Room Library movie was deleted                                 both
     lib:reqAll {}                "send me the whole room library" (sent right after hello)         both
     lib:all    {movies:[...]}    the whole room library (chunked), in reply / on first hello       both

   Authorization: a Room Library entry remembers which player's connection added it (addedBy = that
   connection's id). Only a message that actually arrives FROM that same connection id may edit or
   delete it — checked against the wire sender, never a claimed field — so one player can never alter
   or remove the other's shared movie, including by a forged message.

   "Continue Watching" progress is kept separately (keyed by provider+videoId, not by movie id), purely
   local, and is never synced — it's personal to whoever is watching.

   Known, honest limitation (no database): the Room Library lives in each player's own browser and stays
   live in sync while you're linked together, and persists locally between sessions, but there is no
   central copy. If neither player's browser has it any more, it's gone — true of every other save in
   this game already. The library never assumes a pasted link is instantly playable: adding a Google
   Drive movie goes through the same checked path the existing "paste a link" flow uses (cinema/gdrive.js
   fetchMeta) before it's accepted, and a bad/expired/inaccessible link is reported as such.
   ========================================================== */
const CinemaLibrary = (() => {
  const C = CinemaCore;
  const ID_RE = C.ID_RE;
  const LOCAL_ID_RE = { youtube: C.YT_ID, gdrive: C.DRIVE_ID, direct: C.DIRECT_URL_RE };
  const MAX_POSTER_BYTES = 60000;          // an uploaded poster is downscaled/compressed to fit this (library_ui.js resizeImage)
  const MAX_SUB_TEXT_BYTES = 450000;       // local-only cap for an uploaded subtitle file's converted text
  const MAX_MSG_BYTES = 46000;             // keeps one lib:add / lib:all chunk well under Ably's per-message size limit
  const ALL_CHUNK = 8;                     // movies per lib:all message, so a big library can't blow the size limit in one go

  const now = () => Date.now();
  const clamp = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f]/g, "").trim().slice(0, n);
  const safeNum = (v, lo, hi, dflt) => (typeof v === "number" && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt);
  function byteLen(s) { try { return new TextEncoder().encode(s).length; } catch (e) { return s.length * 2; } }

  /* ---------- "mine" validation: still trusts nothing (a hand-edited localStorage value must not be able
     to break rendering either), but is more permissive than the wire validator — a data: poster and an
     uploaded subtitle file are fine here; they simply never leave this browser. ---------- */
  function validateLocalPoster(v) {
    const s = String(v == null ? "" : v);
    if (/^https:\/\//.test(s) && s.length <= 900) return s;
    if (/^data:image\/(png|jpeg|webp);base64,/.test(s) && byteLen(s) <= MAX_POSTER_BYTES) return s;
    return "";
  }
  function validateLocalSub(o) {
    if (!o || typeof o !== "object" || !o.kind || o.kind === "none") return null;
    const lang = clamp(o.lang, 20), label = clamp(o.label, 60) || "Subtitles", enabled = o.enabled !== false;
    if (o.kind === "url") { const u = clamp(o.url, 900); return /^https:\/\//.test(u) ? { kind: "url", url: u, lang, label, enabled } : null; }
    if (o.kind === "file") { const vtt = typeof o.vtt === "string" ? o.vtt.slice(0, MAX_SUB_TEXT_BYTES) : ""; return vtt ? { kind: "file", vtt, lang, label, enabled } : null; }
    return null;
  }
  function validateLocalMovie(o) {
    if (!o || typeof o !== "object") return null;
    const idRe = LOCAL_ID_RE[o.provider]; if (!idRe || !idRe.test(o.videoId || "")) return null;
    const title = clamp(o.title, 160); if (!title) return null;
    return {
      id: ID_RE.test(o.id || "") ? o.id : C.randomId(), provider: o.provider, videoId: o.videoId, title,
      desc: clamp(o.desc, 2000), category: clamp(o.category, 60) || "Uncategorized",
      year: Number.isInteger(o.year) && o.year > 1870 && o.year < 2200 ? o.year : null,
      poster: validateLocalPoster(o.poster),
      durationSec: safeNum(o.durationSec, 0, 1e7, 0),
      subtitle: validateLocalSub(o.subtitle),
      addedBy: ID_RE.test(o.addedBy || "") ? o.addedBy : null,
      addedByName: clamp(o.addedByName, 24),
      createdAt: Number.isFinite(o.createdAt) ? o.createdAt : now(),
      updatedAt: Number.isFinite(o.updatedAt) ? o.updatedAt : now(),
      scope: "mine",
    };
  }

  /* ---------- storage ---------- */
  function loadWith(key, fn) { try { const raw = localStorage.getItem(key); if (!raw) return []; const arr = JSON.parse(raw); return Array.isArray(arr) ? arr.map(fn).filter(Boolean) : []; } catch (e) { return []; } }
  function loadObj(key) { try { const raw = localStorage.getItem(key); if (!raw) return {}; const o = JSON.parse(raw); return o && typeof o === "object" && !Array.isArray(o) ? o : {}; } catch (e) { return {}; } }
  function persist(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* storage full/disabled: stays in memory for this session */ } }

  /* ---------- search / sort / categories (pure) ---------- */
  function search(list, q) {
    q = String(q || "").trim().toLowerCase(); if (!q) return list.slice();
    return list.filter((m) => (m.title + " " + m.category + " " + (m.desc || "") + " " + (m.year || "")).toLowerCase().includes(q));
  }
  function sortList(list, mode) {
    const out = list.slice();
    if (mode === "title") out.sort((a, b) => a.title.localeCompare(b.title));
    else out.sort((a, b) => b.updatedAt - a.updatedAt);        // "recent" (default)
    return out;
  }
  function categoriesOf(list) { return Array.from(new Set(list.map((m) => m.category).filter(Boolean))).sort(); }

  /* ---------- the controller: one per cinema room ---------- */
  class Store {
    constructor({ self, notify }) {
      this.self = self; this.notify = notify || (() => {});
      this.mine = loadWith("mv.lib.mine.v1", validateLocalMovie);
      this.progress = loadObj("mv.lib.progress.v1");
      this.roomKey = "local"; this.room = loadWith(this._roomStoreKey(), C.validateLibMovie);
      this.link = null; this._unsub = [];
      this.listeners = new Set();
    }
    _roomStoreKey() { return "mv.lib.room." + String(this.roomKey).replace(/[^A-Za-z0-9_-]/g, "") + ".v1"; }
    onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
    _changed() { for (const f of this.listeners) { try { f(); } catch (e) { console.error(e); } } }

    setLink(link) {
      this._unsub.forEach((u) => u()); this._unsub = [];
      this.link = link;
      this._openRoom(link ? link.roomKey : "local");
      if (!link) return;
      const on = (t, fn) => this._unsub.push(link.on(t, fn.bind(this)));
      on("open", this._onOpen); on("hello", this._onHello);
      on("lib:all", this._onAll); on("lib:add", this._onAdd); on("lib:remove", this._onRemove); on("lib:reqAll", this._onReqAll);
    }
    _openRoom(key) {
      key = key || "local";
      if (this.roomKey === key && this._loaded) return;
      this.roomKey = key; this.room = loadWith(this._roomStoreKey(), C.validateLibMovie); this._loaded = true; this._changed();
    }
    _saveRoom() { persist(this._roomStoreKey(), this.room); }
    _saveMine() { persist("mv.lib.mine.v1", this.mine); }
    _saveProgress() { persist("mv.lib.progress.v1", this.progress); }
    _send(type, payload) { return this.link ? this.link.send(type, payload) : false; }
    _coll(scope) { return scope === "room" ? this.room : this.mine; }

    /* ---------- reading ---------- */
    list(scope, { query, category, sort } = {}) {
      let out = this._coll(scope).slice();
      if (category) out = out.filter((m) => m.category === category);
      if (query) out = search(out, query);
      return sortList(out, sort || "recent");
    }
    get(scope, id) { return this._coll(scope).find((m) => m.id === id) || null; }
    categories(scope) { return categoriesOf(this._coll(scope)); }
    recentlyAdded(scope, n) { return sortList(this._coll(scope), "recent").slice(0, n || 10); }
    _progKey(m) { return m.provider + "|" + m.videoId; }
    getProgress(m) { const p = this.progress[this._progKey(m)]; return p && p.dur > 0 ? { pos: p.pos, dur: p.dur } : null; }
    continueWatching(n) {
      const out = [];
      for (const scope of ["mine", "room"]) for (const m of this._coll(scope)) {
        const p = this.progress[this._progKey(m)];
        if (p && p.dur > 0 && p.pos > 5 && p.pos < p.dur * 0.96) out.push({ m, pos: p.pos, dur: p.dur, at: p.updatedAt });
      }
      out.sort((a, b) => b.at - a.at);
      return out.slice(0, n || 8);
    }
    saveProgress(m, pos, dur) {
      if (!(dur > 0)) return;
      this.progress[this._progKey(m)] = { pos: Math.max(0, Math.min(pos, dur)), dur, updatedAt: now() };
      this._saveProgress();
    }
    // The library entry (if any) whose link resolves to this exact video — used by the room integration
    // (cinema/room.js) to auto-apply a movie's own subtitles / track its progress for WHOEVER is watching,
    // including the partner who never clicked the library card themselves (their video arrived via the
    // ordinary cin:state sync) — see the room.js "Movie Library integration" comment.
    findByVideo(provider, videoId) {
      for (const scope of ["mine", "room"]) for (const m of this._coll(scope)) if (m.provider === provider && m.videoId === videoId) return { scope, movie: m };
      return null;
    }

    /* ---------- writing ---------- */
    canEditRoom(movie) { return !movie.addedBy || movie.addedBy === this.self.id; }
    build(scope, data, existing) {
      const title = clamp(data.title, 160); if (!title) return { ok: false, error: "Give the movie a title." };
      if (!data.provider || !data.videoId) return { ok: false, error: "Paste a video link first." };
      const raw = {
        id: existing ? existing.id : C.randomId(), provider: data.provider, videoId: data.videoId, title,
        desc: data.desc, category: data.category, year: data.year, poster: data.poster,
        durationSec: data.durationSec, subtitle: data.subtitle,
        addedBy: this.self.id, addedByName: this.self.name,
        createdAt: existing ? existing.createdAt : now(), updatedAt: now(),
      };
      if (scope === "room") {
        const v = C.validateLibMovie(raw);
        if (!v) return { ok: false, error: "Couldn't save that movie — double-check the video link and title." };
        const bytes = byteLen(JSON.stringify(v));
        if (bytes > MAX_MSG_BYTES) return { ok: false, error: "That's too large to share with the Room Library (an uploaded poster/subtitle file stays local — try an image or subtitle URL instead)." };
        return { ok: true, movie: v };
      }
      const v = validateLocalMovie(raw);
      if (!v) return { ok: false, error: "Couldn't save that movie — double-check the video link and title." };
      return { ok: true, movie: v };
    }
    addMine(data) { const r = this.build("mine", data, null); if (!r.ok) return r; this.mine.push(r.movie); this._saveMine(); this._changed(); return r; }
    addRoom(data) {
      const r = this.build("room", data, null); if (!r.ok) return r;
      this.room.push(r.movie); this._saveRoom(); this._send("lib:add", { movie: r.movie }); this._changed(); return r;
    }
    updateMine(id, data) {
      const existing = this.get("mine", id); if (!existing) return { ok: false, error: "That movie is gone." };
      const r = this.build("mine", data, existing); if (!r.ok) return r;
      const i = this.mine.findIndex((m) => m.id === id); this.mine[i] = r.movie; this._saveMine(); this._changed(); return r;
    }
    updateRoom(id, data) {
      const existing = this.get("room", id); if (!existing) return { ok: false, error: "That movie is gone." };
      if (!this.canEditRoom(existing)) return { ok: false, error: "Only whoever added this movie to the Room Library can edit it." };
      const r = this.build("room", data, existing); if (!r.ok) return r;
      const i = this.room.findIndex((m) => m.id === id); this.room[i] = r.movie; this._saveRoom(); this._send("lib:add", { movie: r.movie }); this._changed(); return r;
    }
    removeMine(id) { const i = this.mine.findIndex((m) => m.id === id); if (i < 0) return { ok: false }; this.mine.splice(i, 1); this._saveMine(); this._changed(); return { ok: true }; }
    removeRoom(id) {
      const existing = this.get("room", id); if (!existing) return { ok: false };
      if (!this.canEditRoom(existing)) return { ok: false, error: "Only whoever added this movie to the Room Library can delete it." };
      const i = this.room.findIndex((m) => m.id === id); this.room.splice(i, 1); this._saveRoom(); this._send("lib:remove", { id }); this._changed(); return { ok: true };
    }
    saveRoomToMine(id) {
      const m = this.get("room", id); if (!m) return { ok: false, error: "That movie is gone." };
      const copy = validateLocalMovie(Object.assign({}, m, { id: C.randomId(), addedBy: null, addedByName: "", createdAt: now(), updatedAt: now() }));
      if (!copy) return { ok: false, error: "Couldn't copy that movie." };
      this.mine.push(copy); this._saveMine(); this._changed(); return { ok: true, movie: copy };
    }

    /* ---------- wire ---------- */
    _onOpen() { this._openRoom(this.link.roomKey); }
    _onHello() { this._openRoom(this.link.roomKey); this._send("lib:reqAll", {}); this._sendAllRoom(); }
    _onReqAll() { this._sendAllRoom(); }
    _sendAllRoom() {
      const list = this.room;
      if (!list.length) { this._send("lib:all", { movies: [] }); return; }
      for (let i = 0; i < list.length; i += ALL_CHUNK) this._send("lib:all", { movies: list.slice(i, i + ALL_CHUNK) });
    }
    _onAll(m) {
      const list = Array.isArray(m.movies) ? m.movies : []; let changed = false;
      for (const raw of list) {
        const v = C.validateLibMovie(raw); if (!v || !this._acceptFromWire(v, m.f)) continue;
        const i = this.room.findIndex((x) => x.id === v.id);
        if (i < 0) { this.room.push(v); changed = true; } else if (this.room[i].updatedAt < v.updatedAt) { this.room[i] = v; changed = true; }
      }
      if (changed) { this._saveRoom(); this._changed(); }
    }
    _onAdd(m) {
      const v = C.validateLibMovie(m.movie); if (!v || !this._acceptFromWire(v, m.f)) return;
      const i = this.room.findIndex((x) => x.id === v.id);
      if (i < 0) this.room.push(v); else if (this.room[i].updatedAt < v.updatedAt) this.room[i] = v; else return;
      this._saveRoom(); this._changed();
    }
    _onRemove(m) {
      const id = typeof m.id === "string" ? m.id : null; if (!id) return;
      const i = this.room.findIndex((x) => x.id === id); if (i < 0) return;
      if (this.room[i].addedBy && this.room[i].addedBy !== m.f) return;     // only the real owning connection may delete it
      this.room.splice(i, 1); this._saveRoom(); this._changed();
    }
    // A movie claiming an owner must actually come from that owner's own connection (stops one player
    // forging an edit "as" the other); an un-owned entry (addedBy: null) may come from anyone.
    _acceptFromWire(v, fromId) { return !v.addedBy || v.addedBy === fromId; }
  }

  const api = { Store, search, sortList, categoriesOf, validateLocalMovie, byteLen, MAX_POSTER_BYTES, MAX_SUB_TEXT_BYTES, MAX_MSG_BYTES };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  return api;
})();
