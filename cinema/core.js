"use strict";
/* ==========================================================
   Moonlight Valley — co-op cinema: pure logic (no DOM, no network, no game objects).
   URL parsing/validation, shared-state validation, drift maths, and the ordering rule that makes two players who
   can BOTH control playback converge on one state (Lamport-style sequence numbers + a deterministic tie-break).
   Loaded in the browser as a global (CinemaCore) and by node (tools/test_cinema.js) via module.exports.
   ========================================================== */
const CinemaCore = (() => {
  const SYNC = {
    TOLERANCE_S: 1.5,            // a player may drift this far from the shared timeline before we seek (avoids constant seeking / stutter)
    BIG_DRIFT_S: 8,              // beyond this we seek again sooner
    COOLDOWN_MS: 4000,           // minimum gap between two drift corrections
    BIG_COOLDOWN_MS: 1500,
    LEAD_S: 0.25,                // seek slightly ahead to cover the seek latency
    BEAT_MS: 2000,               // heartbeat (both players send one)
    STALE_BEAT_MS: 9000,         // "partner not responding" after this long without a beat
    SETTLE_MS: 1500,             // after any command (ours or applied from the partner) auto-correction stays quiet this long, so it never fights a seek
    MAX_POSITION_S: 60 * 60 * 24,
    MAX_EXTRAPOLATE_S: 60 * 60 * 6,
  };
  const PLAYBACK = ["loading", "playing", "paused", "buffering", "ended"];
  const CMDS = ["load", "play", "pause", "seek", "rate", "ended", "end"];            // what a state change was ("cmd" field; informational)
  const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
  const YT_ID = /^[A-Za-z0-9_-]{11}$/;
  const DRIVE_ID = /^[A-Za-z0-9_-]{15,100}$/;                                          // Google Drive file ids (typically 28-44 chars)
  // A "direct link" video's id IS the playable URL itself (https only; no quotes/angle-brackets/whitespace,
  // since it is never used as HTML — only as a <video> src / fetch target — but is still kept narrow for safety).
  const DIRECT_URL_RE = /^https:\/\/[^\s"'<>]{1,900}$/;
  const VIDEO_ID = { youtube: YT_ID, gdrive: DRIVE_ID, direct: DIRECT_URL_RE };         // id shape per provider
  const YT_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com", "youtu.be", "www.youtu.be"]);

  const num = (v, lo, hi, dflt) => (typeof v === "number" && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt);
  const fmtTime = (s) => {
    if (typeof s !== "number" || !isFinite(s) || s < 0) return "--:--";
    s = Math.floor(s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return (h ? h + ":" + String(m).padStart(2, "0") : String(m)) + ":" + String(x).padStart(2, "0");
  };
  const randomId = () => {
    const a = new Uint8Array(9);
    (typeof crypto !== "undefined" && crypto.getRandomValues) ? crypto.getRandomValues(a) : a.forEach((_, i) => (a[i] = Math.floor(Math.random() * 256)));
    return Array.from(a, (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 12);
  };

  // "90", "90s", "1m30s", "1h2m3s" -> seconds (or 0)
  function parseStart(v) {
    if (!v) return 0;
    if (/^\d{1,6}$/.test(v)) return Math.min(+v, SYNC.MAX_POSITION_S);
    const m = /^(?:(\d{1,3})h)?(?:(\d{1,3})m)?(?:(\d{1,6})s)?$/.exec(v);
    if (!m || (!m[1] && !m[2] && !m[3])) return 0;
    return Math.min((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0), SYNC.MAX_POSITION_S);
  }

  /* ---------- YouTube URL -> { ok, provider, videoId, start, url } ---------- */
  function parseYouTube(input) {
    let s = String(input == null ? "" : input).trim();
    if (!s) return { ok: false, kind: "empty", error: "Paste a YouTube link first." };
    if (s.length > 300) return { ok: false, kind: "invalid", error: "That link is too long to be a video link." };
    if (/^(?:www\.|m\.)?(?:youtube\.com|youtu\.be)\//i.test(s)) s = "https://" + s;       // allow links pasted without the scheme
    let u;
    try { u = new URL(s); } catch (e) { return { ok: false, kind: "invalid", error: "That doesn't look like a link." }; }
    if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, kind: "invalid", error: "Only http(s) links are supported." };
    if (u.username || u.password) return { ok: false, kind: "invalid", error: "Links with a username or password are not supported." };
    const host = u.hostname.toLowerCase().replace(/\.$/, "");
    if (!YT_HOSTS.has(host)) return { ok: false, kind: "host", host, error: "Unsupported link." };
    let id = null;
    const parts = u.pathname.split("/").filter(Boolean);
    if (host === "youtu.be" || host === "www.youtu.be") id = parts[0];
    else if (parts[0] === "watch") id = u.searchParams.get("v");
    else if (["embed", "shorts", "live", "v"].includes(parts[0])) id = parts[1];
    if (!id || !YT_ID.test(id)) return { ok: false, kind: "invalid", error: "I couldn't find a valid YouTube video ID in that link (playlists and channel pages aren't supported)." };
    const start = parseStart(u.searchParams.get("t") || u.searchParams.get("start") || "");
    return { ok: true, provider: "youtube", videoId: id, start, url: "https://www.youtube.com/watch?v=" + id };
  }

  /* ---------- Google Drive share link -> { ok, provider: "gdrive", videoId: fileId, start: 0, url } ----------
     Accepts the usual share formats and nothing else:  /file/d/ID/view|preview|edit, /file/u/0/d/ID, /open?id=ID, /uc?id=ID,
     drive.usercontent.google.com/download?id=ID.  Folders, Docs/Sheets/Slides and anything on another host are refused. */
  const DRIVE_HOSTS = new Set(["drive.google.com", "www.drive.google.com", "docs.google.com", "drive.usercontent.google.com"]);
  function parseDrive(input) {
    let s = String(input == null ? "" : input).trim();
    if (!s) return { ok: false, kind: "empty", error: "Paste a link first." };
    if (s.length > 400) return { ok: false, kind: "invalid", error: "That link is too long to be a Drive link." };
    if (/^(?:www\.)?(?:drive|docs)\.google\.com\//i.test(s) || /^drive\.usercontent\.google\.com\//i.test(s)) s = "https://" + s;
    let u;
    try { u = new URL(s); } catch (e) { return { ok: false, kind: "host" }; }
    if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, kind: "host" };
    const host = u.hostname.toLowerCase().replace(/\.$/, "");
    if (!DRIVE_HOSTS.has(host)) return { ok: false, kind: "host" };
    if (u.username || u.password) return { ok: false, kind: "invalid", error: "Links with a username or password are not supported." };
    const parts = u.pathname.split("/").filter(Boolean);
    const isFolder = parts.includes("folders") || parts[0] === "drive" || parts[0] === "folderview";
    if (isFolder) return { ok: false, kind: "drive", error: "That's a Drive folder, not a video. Open the video file, choose Share → Copy link, and paste that." };
    if (host === "docs.google.com" && ["document", "spreadsheets", "presentation", "forms", "drawings"].includes(parts[0])) return { ok: false, kind: "drive", error: "That's a Google Docs-type file, not a video. Paste the link to a video file in Drive." };
    let id = null;
    const d = parts.indexOf("d");
    if (parts.includes("file") && d >= 0) id = parts[d + 1];
    else if (["open", "uc", "download"].includes(parts[0])) id = u.searchParams.get("id");
    if (!id || !DRIVE_ID.test(id)) return { ok: false, kind: "drive", error: "I couldn't find a Drive file ID in that link. Use a link like drive.google.com/file/d/…/view (Share → Copy link)." };
    return { ok: true, provider: "gdrive", videoId: id, start: 0, url: "https://drive.google.com/file/d/" + id + "/view" };
  }

  /* ---------- a direct video link (plain https URL to a video file) -> { ok, provider: "direct", videoId: url, start: 0, url } ----------
     Only https, and only an extension the browser can plausibly decode natively (no server, no conversion — unlike Drive/HEVC).
     This is a FORMAT check, not an accessibility check: a link can look right and still 404, be CORS-blocked, or use an
     unsupported codec inside a supported container — those are reported by the player itself when it actually tries to load it
     (never claimed as "verified" here). Google Drive share/preview pages are explicitly refused with a clear redirect to the
     Drive flow, since a share link is not a direct video URL even though it looks like a link to the file. */
  const DIRECT_EXT_RE = /\.(mp4|m4v|webm|ogg|ogv|mov)(?:[?#]|$)/i;
  function parseDirectVideo(input) {
    let s = String(input == null ? "" : input).trim();
    if (!s) return { ok: false, kind: "empty", error: "Paste a direct video link first." };
    if (s.length > 900) return { ok: false, kind: "invalid", error: "That link is too long to be a video link." };
    if (/^(?:drive|docs)\.google\.com\//i.test(s) || /^www\.(?:drive|docs)\.google\.com\//i.test(s)) s = "https://" + s;
    let u;
    try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : "https://" + s); } catch (e) { return { ok: false, kind: "invalid", error: "That doesn't look like a link." }; }
    if (u.protocol !== "https:") return { ok: false, kind: "invalid", error: "Direct video links must start with https:// (plain http isn't supported here)." };
    if (u.username || u.password) return { ok: false, kind: "invalid", error: "Links with a username or password are not supported." };
    const host = u.hostname.toLowerCase().replace(/\.$/, "");
    if (DRIVE_HOSTS.has(host) || host === "youtube.com" || host === "www.youtube.com" || host === "youtu.be" || host === "m.youtube.com") {
      return { ok: false, kind: "wrongtype", error: "That's a Google Drive / YouTube link. Use the Google Drive field (or paste it in the main video box) instead of Direct Video Link." };
    }
    if (!DIRECT_EXT_RE.test(u.pathname + u.search)) return { ok: false, kind: "invalid", error: "That link doesn't look like a direct video file (expected .mp4, .webm, .ogg or .mov). If it's a page that merely links to or shows a video, paste the actual file link." };
    return { ok: true, provider: "direct", videoId: u.toString(), start: 0, url: u.toString() };
  }

  const NETMIRROR_RE = /(^|\.)netmirror[a-z0-9-]*\.[a-z.]+$/i;
  function hostOf(input) {
    try { let s = String(input).trim(); if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = "https://" + s; return new URL(s).hostname.toLowerCase().replace(/\.$/, ""); } catch (e) { return ""; }
  }

  /* ---------- the shared session state ----------
     { sessionId, by, provider, videoId, start, playback, position, ts, rate, rev, status, cmd }
     Nobody is "the host": either player may issue a command. Every command produces a new state with
       rev = (highest rev this player has ever seen) + 1   (a Lamport counter: a monotonically increasing sequence number)
       by  = who issued it,   ts = the issuer's clock when it was issued,   cmd = what it was.
     The newest (rev, by) wins everywhere (see order / newerState), so simultaneous commands converge on one final state. */
  function validateState(o, providers = ["youtube"]) {
    if (!o || typeof o !== "object") return null;
    if (!ID_RE.test(o.sessionId || "") || !ID_RE.test(o.by || "")) return null;
    if (!providers.includes(o.provider)) return null;
    const idRe = VIDEO_ID[o.provider];
    if (idRe && !idRe.test(o.videoId || "")) return null;
    if (!idRe && !ID_RE.test(o.videoId || "")) return null;
    if (!PLAYBACK.includes(o.playback)) return null;
    if (o.status !== "active" && o.status !== "ended") return null;
    if (!Number.isInteger(o.rev) || o.rev < 0 || o.rev > 1e9) return null;
    if (typeof o.ts !== "number" || !isFinite(o.ts)) return null;
    return {
      sessionId: o.sessionId, by: o.by, provider: o.provider, videoId: o.videoId,
      start: num(o.start, 0, SYNC.MAX_POSITION_S, 0), playback: o.playback,
      position: num(o.position, 0, SYNC.MAX_POSITION_S, 0), ts: o.ts, rate: nearestRate(num(o.rate, 0.25, 2, 1)),
      rev: o.rev, status: o.status, cmd: CMDS.includes(o.cmd) ? o.cmd : "seek",
    };
  }
  const nearestRate = (r) => RATES.reduce((b, x) => (Math.abs(x - r) < Math.abs(b - r) ? x : b), 1);

  // > 0 when state a is newer than b, < 0 when older, 0 when it is the very same command. Total order: sequence number, then sender id.
  function order(a, b) {
    if (a.rev !== b.rev) return a.rev - b.rev;
    return a.by === b.by ? 0 : a.by > b.by ? 1 : -1;
  }
  // The state both players settle on. null / missing never beats a real one (a late joiner adopts what is already playing);
  // an "ended" state is an ordinary state, so a later end beats an earlier play and a later load beats an end.
  function newerState(a, b) {
    if (!a) return b || null;
    if (!b) return a;
    return order(a, b) >= 0 ? a : b;
  }

  // A heartbeat only carries the volatile fields; returns null when it can't be trusted.
  function validateBeat(o) {
    if (!o || typeof o !== "object" || !ID_RE.test(o.sessionId || "") || !ID_RE.test(o.by || "") || !PLAYBACK.includes(o.playback)) return null;
    if (!Number.isInteger(o.rev) || o.rev < 0 || typeof o.ts !== "number" || !isFinite(o.ts)) return null;
    return { sessionId: o.sessionId, by: o.by, rev: o.rev, playback: o.playback, position: num(o.position, 0, SYNC.MAX_POSITION_S, 0), ts: o.ts, rate: nearestRate(num(o.rate, 0.25, 2, 1)), buf: o.buf === true };
  }

  // Where the shared playhead is right now (nowMs = the clock of whoever issued the state, as estimated on this machine).
  function targetPosition(st, hostNowMs) {
    if (st.playback !== "playing") return st.position;
    const dt = Math.min(SYNC.MAX_EXTRAPOLATE_S, Math.max(0, (hostNowMs - st.ts) / 1000));
    return Math.min(SYNC.MAX_POSITION_S, st.position + dt * st.rate);
  }

  // Seek only when we're really off, and not more often than the cooldown (a seek restarts buffering = stutter).
  function decideSeek({ current, target, nowMs, lastSeekMs, force = false }) {
    const drift = Math.abs(current - target);
    if (!isFinite(drift)) return false;
    if (force) return drift > 0.5;
    const since = nowMs - lastSeekMs;
    if (drift > SYNC.BIG_DRIFT_S) return since >= SYNC.BIG_COOLDOWN_MS;
    return drift > SYNC.TOLERANCE_S && since >= SYNC.COOLDOWN_MS;
  }

  // What this player's own player should be doing for the shared state.
  // Buffering is deliberately NOT a state we mirror: if one player buffers the other keeps playing (no pause/play toggling on
  // both sides); the one that buffered is brought back to the shared position when it recovers (see Session._align).
  function desiredAction(st, local) {
    // local: "playing" | "paused" | "buffering" | "unstarted" | "ended" | "cued"
    if (st.status !== "active") return "stop";
    if (st.playback === "playing") return local === "playing" || local === "buffering" ? "keep" : "play";
    return local === "playing" ? "pause" : "keep";                         // paused / loading / ended
  }

  /* ---------- presence packets from the partner ---------- */
  const WHERE = ["home", "gaming", "cinema", "out"], DIRS = ["up", "down", "left", "right"];
  function validatePos(o) {
    if (!o || typeof o !== "object" || !WHERE.includes(o.w)) return null;
    const out = { w: o.w };
    if (o.w !== "out") {
      if (typeof o.x !== "number" || typeof o.y !== "number" || !isFinite(o.x) || !isFinite(o.y) || Math.abs(o.x) > 20000 || Math.abs(o.y) > 20000) return null;
      out.x = o.x; out.y = o.y; out.d = DIRS.includes(o.d) ? o.d : "down"; out.mv = !!o.mv; out.st = o.st === 0 || o.st === 1 ? o.st : -1;
    }
    out.g = o.g === "female" ? "female" : "male";
    out.nm = typeof o.nm === "string" ? o.nm.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 24) || "Partner" : "Partner";
    // Clothing sync: only the outfit IDENTIFIER crosses the wire (never sprite art), and it's
    // validated as a plain lowercase id before anything touches it, same as every other field here.
    out.ot = typeof o.ot === "string" && /^[a-z0-9_]{1,32}$/.test(o.ot) ? o.ot : null;
    return out;
  }

  /* ---------- chat messages ---------- */
  function validateChat(o) {
    if (!o || typeof o !== "object") return null;
    if (typeof o.text !== "string") return null;
    const text = o.text.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 500);
    if (!text) return null;
    const ts = typeof o.ts === "number" && isFinite(o.ts) ? o.ts : Date.now();
    return { text, ts };
  }

  /* ---------- quick reactions: a small floating emoji, picked from a wheel and broadcast to your partner.
     REACTIONS is just the default 6 shown until a player customizes their own wheel (cinema/ui.js stores that
     choice in localStorage, per-device); REACTIONS_ALL is the full curated palette a wheel can be built from.
     Validation is a strict allow-list on BOTH ends against REACTIONS_ALL (never trust a peer's JSON, and never
     trust the SENDER's own current wheel either, since the two players' customized wheels can differ) — an
     incoming "react" message is only ever shown if its emoji is literally one of these, exactly like
     validateChat strips anything that isn't a plain, bounded string. ---------- */
  const REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🎉"];
  const REACTIONS_ALL = ["👍", "👎", "❤️", "😂", "😮", "😢", "🎉", "😡", "🔥", "👏", "🎵", "🤔", "😴", "🥳", "💯", "😍", "🙌", "😭", "🤯", "👀", "🍕", "☕", "⭐", "💀"];
  function validateReact(o) {
    if (!o || typeof o !== "object") return null;
    if (typeof o.e !== "string" || !REACTIONS_ALL.includes(o.e)) return null;
    const ts = typeof o.ts === "number" && isFinite(o.ts) ? o.ts : Date.now();
    return { e: o.e, ts };
  }

  /* ---------- cinema library: movie records (My Library is local-only and never validated this strictly;
     this validator exists for ROOM LIBRARY records that arrive over the co-op link — never trust a peer's JSON). ---------- */
  const LIB_PROVIDERS = ["youtube", "gdrive", "direct"];
  const LIB_SUB_KIND = ["none", "url"];                          // "file" (an uploaded .srt/.vtt) never crosses the wire — too big, and untrusted text we'd have to re-validate as a file anyway
  const HTTPS_URL_RE = /^https:\/\/[^\s"'<>]{1,900}$/;
  const str = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, "").trim().slice(0, max) : "");
  function validateLibMovie(o) {
    if (!o || typeof o !== "object") return null;
    if (!ID_RE.test(o.id || "")) return null;
    if (!LIB_PROVIDERS.includes(o.provider)) return null;
    const idRe = VIDEO_ID[o.provider];
    if (!idRe || !idRe.test(o.videoId || "")) return null;
    if (!ID_RE.test(o.addedBy || "")) return null;
    if (!Number.isInteger(o.updatedAt) || o.updatedAt < 0) return null;
    const title = str(o.title, 120); if (!title) return null;
    let sub = null;
    if (o.subtitle && typeof o.subtitle === "object" && LIB_SUB_KIND.includes(o.subtitle.kind) && o.subtitle.kind !== "none") {
      const url = str(o.subtitle.url, 900);
      if (url && HTTPS_URL_RE.test(url)) sub = { kind: "url", url, lang: str(o.subtitle.lang, 12) || "und", label: str(o.subtitle.label, 60) || "Subtitles", enabled: o.subtitle.enabled !== false };
    }
    const poster = str(o.poster, 900);
    return {
      id: o.id, provider: o.provider, videoId: o.videoId,
      title, desc: str(o.desc, 500), category: str(o.category, 40) || "Uncategorized",
      year: Number.isInteger(o.year) && o.year > 1870 && o.year < 2200 ? o.year : null,
      // Room Library posters are a URL only (never a data: image) — an uploaded poster is too big for a co-op wire message
      // and silently dropped by the link's own size cap, so it's kept local to "My Library" instead (see cinema/library.js).
      poster: poster && HTTPS_URL_RE.test(poster) ? poster : "",
      durationSec: num(o.durationSec, 0, 3600 * 24 * 10, 0),
      subtitle: sub, addedBy: o.addedBy, addedByName: str(o.addedByName, 24) || "Partner",
      createdAt: Number.isInteger(o.createdAt) && o.createdAt >= 0 ? o.createdAt : o.updatedAt, updatedAt: o.updatedAt, scope: "room",
    };
  }

  /* ---------- admin-controlled central library: one movie record, stored server-side (api/_store.js).
     More permissive than validateLibMovie (an admin-uploaded poster/subtitle FILE is allowed, stored as a
     data: URL / inline VTT text, capped in size), but still never trusts the input — same discipline as
     every other validator here, now applied to what arrives at the backend instead of over the co-op link. ---------- */
  const ADMIN_SUB_KIND = ["none", "url", "file"];
  const MAX_ADMIN_POSTER_BYTES = 280000;      // a data: poster (base64 text length) — roughly a 200 KB image
  const MAX_ADMIN_SUB_BYTES = 450000;         // converted WebVTT text, inline
  const DATA_IMG_RE = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/;
  function validateAdminPoster(v) {
    const s = String(v == null ? "" : v);
    if (!s) return "";
    if (HTTPS_URL_RE.test(s) && s.length <= 900) return s;
    if (DATA_IMG_RE.test(s) && s.length <= MAX_ADMIN_POSTER_BYTES) return s;
    return "";
  }
  function validateAdminSub(o) {
    if (!o || typeof o !== "object" || !ADMIN_SUB_KIND.includes(o.kind) || o.kind === "none") return null;
    const lang = str(o.lang, 20) || "und", label = str(o.label, 60) || "Subtitles", enabled = o.enabled !== false;
    if (o.kind === "url") { const u = str(o.url, 900); return HTTPS_URL_RE.test(u) ? { kind: "url", url: u, lang, label, enabled } : null; }
    if (o.kind === "file") { const vtt = typeof o.vtt === "string" ? o.vtt.slice(0, MAX_ADMIN_SUB_BYTES) : ""; return vtt ? { kind: "file", vtt, lang, label, enabled } : null; }
    return null;
  }
  // o.id / o.createdAt / o.updatedAt are assigned by the server (api/library-save.js) before this runs —
  // this function only checks they're the right SHAPE, it never trusts a client-claimed id as authoritative
  // for anything but "which existing record to replace" (and even that is re-checked server-side).
  function validateAdminMovie(o) {
    if (!o || typeof o !== "object") return null;
    if (!ID_RE.test(o.id || "")) return null;
    if (!LIB_PROVIDERS.includes(o.provider)) return null;
    const idRe = VIDEO_ID[o.provider];
    if (!idRe || !idRe.test(o.videoId || "")) return null;
    const title = str(o.title, 160); if (!title) return null;
    if (!Number.isInteger(o.createdAt) || o.createdAt < 0) return null;
    if (!Number.isInteger(o.updatedAt) || o.updatedAt < 0) return null;
    return {
      id: o.id, provider: o.provider, videoId: o.videoId, title,
      desc: str(o.desc, 2000), category: str(o.category, 60) || "Uncategorized",
      year: Number.isInteger(o.year) && o.year > 1870 && o.year < 2200 ? o.year : null,
      poster: validateAdminPoster(o.poster), durationSec: num(o.durationSec, 0, 3600 * 24 * 10, 0),
      subtitle: validateAdminSub(o.subtitle), createdAt: o.createdAt, updatedAt: o.updatedAt,
    };
  }

  /* ---------- subtitles: .srt / .vtt text -> WebVTT (or null if it has no usable cue) ---------- */
  function srtToVtt(raw) {
    const t = String(raw == null ? "" : raw).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
    if (!t) return null;
    const TS = "(?:(\\d{1,3}):)?(\\d{1,2}):(\\d{2})[,.](\\d{1,3})", RE = new RegExp("^\\s*" + TS + "\\s*-->\\s*" + TS);
    const fmt = (h, m, s, ms) => `${String(h ? parseInt(h, 10) : 0).padStart(2, "0")}:${String(m).padStart(2, "0")}:${s}.${String(ms).padEnd(3, "0")}`;
    const out = ["WEBVTT", ""]; let cues = 0;
    for (const block of t.replace(/^WEBVTT[^\n]*\n/, "").split(/\n{2,}/)) {
      const lines = block.split("\n"), i = lines.findIndex((l) => l.includes("-->")); if (i < 0) continue;
      const m = RE.exec(lines[i]); if (!m) continue;
      const text = lines.slice(i + 1).join("\n").replace(/\{\\[^}]*\}/g, "").replace(/-->/g, "->").trim();   // drop ASS-style {\an8} tags
      if (!text) continue;
      out.push(`${fmt(m[1], m[2], m[3], m[4])} --> ${fmt(m[5], m[6], m[7], m[8])}`, text, ""); cues++;
    }
    return cues ? out.join("\n") : null;
  }

  const api = { srtToVtt, SYNC, PLAYBACK, CMDS, RATES, YT_ID, DRIVE_ID, DIRECT_URL_RE, HTTPS_URL_RE, ID_RE, parseYouTube, parseDrive, parseDirectVideo, parseStart, hostOf, NETMIRROR_RE, validateState, validateBeat, order, newerState, targetPosition, decideSeek, desiredAction, validatePos, validateChat, REACTIONS, REACTIONS_ALL, validateReact, validateLibMovie, validateAdminMovie, MAX_ADMIN_POSTER_BYTES, MAX_ADMIN_SUB_BYTES, fmtTime, randomId, nearestRate };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  return api;
})();
