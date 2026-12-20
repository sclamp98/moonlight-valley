"use strict";
/* ==========================================================
   Moonlight Valley — the Main Hall piano.
   Sit at the stool next to the piano and press E: a two-octave on-screen keyboard appears (also playable
   with the keyboard, Z-M / Q-U, same layout as most browser pianos). Notes play locally and are broadcast,
   best-effort, to anyone else currently in the SAME room over the existing co-op relay link (cinema/relay.js)
   -- a new "piano" message type riding the exact same generic channel already used for "pos"/"chat"
   (see cinema/room.js's `this.link.on("pos", ...)` / `this.link.on("chat", ...)`), so no networking code is
   duplicated and nothing cinema-specific is touched. Works solo too: send() on a closed/absent link is a no-op.
   Samples: assets/audio/piano/*.mp3 -- MIT-licensed, see assets/audio/piano/NOTICE.md for attribution.
   ========================================================== */
const Piano = (() => {
  // [keyboard event.code, sample file stem (assets/audio/piano/<file>.mp3), is a black key?, key label]
  const KEYS = [
    ["KeyZ", "261-C", 0, "C"], ["KeyS", "277-C-sharp", 1, ""], ["KeyX", "293-D", 0, "D"], ["KeyD", "311-D-sharp", 1, ""],
    ["KeyC", "329-E", 0, "E"], ["KeyV", "349-F", 0, "F"], ["KeyG", "369F-sharp", 1, ""], ["KeyB", "391-G", 0, "G"],
    ["KeyH", "415-G-sharp", 1, ""], ["KeyN", "440-A", 0, "A"], ["KeyJ", "466-A-sharp", 1, ""], ["KeyM", "495-B", 0, "B"],
    ["KeyQ", "523-C", 0, "C"], ["Digit2", "545-C-sharp", 1, ""], ["KeyW", "587-D", 0, "D"], ["Digit3", "622-D-sharp", 1, ""],
    ["KeyE", "659-E", 0, "E"], ["KeyR", "698-F", 0, "F"], ["Digit5", "698-F-sharp", 1, ""], ["KeyT", "783-G", 0, "G"],
    ["Digit6", "830-G-sharp", 1, ""], ["KeyY", "880-A", 0, "A"], ["Digit7", "932-A-sharp", 1, ""], ["KeyU", "987-B", 0, "B"],
  ];
  const FILE_RE = /^[\w-]+$/;
  const byCode = {}; for (const k of KEYS) byCode[k[0]] = k;
  const bufs = {};
  const audioOf = (file) => bufs[file] || (bufs[file] = new Audio(`assets/audio/piano/${file}.mp3`));

  let panel = null, hint = null, open = false, kdFn = null, kuFn = null, hooked = false;

  function flash(file) {
    const el = panel && panel.querySelector(`[data-file="${CSS.escape(file)}"]`);
    if (!el) return;
    el.classList.add("down"); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove("down"), 150);
  }
  function play(file, broadcast) {
    if (!FILE_RE.test(file)) return;
    try { const inst = audioOf(file).cloneNode(); inst.volume = 0.85; inst.play().catch(() => {}); } catch (e) { /* audio blocked until a user gesture - harmless */ }
    flash(file);
    if (broadcast && typeof Cinema !== "undefined" && Cinema.link && window.game) {
      try { Cinema.link.send("piano", { note: file, where: Cinema.where(window.game) }); } catch (e) { /* best-effort */ }
    }
  }
  function remotePlay(m) {
    const g = window.game;
    if (!g || !m || typeof m.note !== "string" || !FILE_RE.test(m.note)) return;
    if (typeof Cinema === "undefined" || Cinema.where(g) !== (typeof m.where === "string" ? m.where : "home")) return; // only heard by players actually in the same room
    play(m.note, false);
  }

  function css() {
    if (document.getElementById("pno-css")) return;
    const s = document.createElement("style"); s.id = "pno-css";
    s.textContent = `
    #pno-panel { position: fixed; left: 50%; bottom: 10px; transform: translateX(-50%); z-index: 60; display: flex; padding: 5px 6px 4px;
      background: linear-gradient(180deg,#2b1d10,#1a1209); border: 2px solid #5a3c1e; border-radius: 8px; box-shadow: 0 6px 18px rgba(0,0,0,.45); opacity: .92; transition: opacity .15s; }
    #pno-panel:hover, #pno-panel:focus-within { opacity: 1; }
    #pno-panel[hidden] { display: none; }
    #pno-panel .pno-key { width: 15px; height: 42px; background: #fff8e8; border: 1px solid #3b2616; border-radius: 0 0 3px 3px; cursor: pointer;
      display: flex; align-items: flex-end; justify-content: center; padding-bottom: 3px; font: bold 8px 'Trebuchet MS', sans-serif; color: #3b2616; user-select: none; touch-action: none; }
    #pno-panel .pno-key.b { width: 10px; height: 27px; margin: 0 -6px; background: #241a12; color: #e8d3a4; border-radius: 0 0 2px 2px; z-index: 2; }
    #pno-panel .pno-key.down { background: #f2c94c; }
    #pno-panel .pno-key.b.down { background: #a8693a; }
    #pno-hint { position: fixed; left: 50%; bottom: 62px; transform: translateX(-50%); z-index: 60; color: #fde6b2; font: bold 11px 'Trebuchet MS', sans-serif;
      background: rgba(20,14,8,.7); padding: 4px 10px; border-radius: 7px; white-space: nowrap; }
    #pno-hint[hidden] { display: none; }
    `;
    document.head.appendChild(s);
  }
  function build() {
    css();
    panel = document.createElement("div"); panel.id = "pno-panel"; panel.hidden = true;
    for (const [, file, black, label] of KEYS) {
      const k = document.createElement("div"); k.className = "pno-key" + (black ? " b" : ""); k.dataset.file = file; k.textContent = label;
      k.addEventListener("pointerdown", (e) => { e.preventDefault(); play(file, true); });
      panel.appendChild(k);
    }
    document.body.appendChild(panel);
    hint = document.createElement("div"); hint.id = "pno-hint"; hint.hidden = true;
    hint.textContent = "Z-M and Q-U play notes · Esc or move to stand up";
    document.body.appendChild(hint);
  }

  function openPiano() {
    if (open) return;
    if (!panel) build();
    open = true; panel.hidden = false; hint.hidden = false;
    kdFn = (e) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target && /^(input|textarea)$/i.test(e.target.tagName)) return;
      if (e.code === "Escape") { if (window.game) window.game.standHall(); return; }
      const k = byCode[e.code]; if (!k) return;
      e.preventDefault(); play(k[1], true);
    };
    kuFn = () => {};
    window.addEventListener("keydown", kdFn, true);
  }
  function closePiano() {
    if (!open) return;
    open = false; if (panel) panel.hidden = true; if (hint) hint.hidden = true;
    if (kdFn) window.removeEventListener("keydown", kdFn, true);
    kdFn = kuFn = null;
  }

  // sit at the stool (the seat nearest the piano's own interact spot), then show the keyboard
  function openAt(game, spot) {
    const room = game.inside;
    if (room && room.seats && room.seats.length && !game.seated) {
      let bi = 0, bd = Infinity;
      room.seats.forEach((s, i) => { const d = Math.abs(s.cx - spot.cx); if (d < bd) { bd = d; bi = i; } });
      game.sitHall(bi);
    }
    openPiano();
  }

  const wrap = (name, fn) => { const o = Game.prototype[name]; Game.prototype[name] = function (...a) { return fn.call(this, o, ...a); }; };
  wrap("update", function (o, dt) {
    if (!hooked && typeof Cinema !== "undefined" && Cinema.link) { hooked = true; Cinema.link.on("piano", remotePlay); }
    if (open) { this.input.down.clear(); this.input.pressed.clear(); if (!this.seated) closePiano(); }
    return o.call(this, dt);
  });
  wrap("standHall", function (o, ...a) { closePiano(); return o.call(this, ...a); });

  return { open: openAt, close: closePiano, get isOpen() { return open; } };
})();
