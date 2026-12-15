"use strict";
/* ==========================================================
   Moonlight Valley — the blue arcade cabinet's new screen: LittleJS Arcade, a full open-source
   collection of 50+ small browser games (github.com/KilledByAPixel/LittleJSArcade, MIT-licensed - see
   arcade-littlejs/LICENSE and arcade-littlejs/README.md for full credit). This REPLACES what the blue
   cabinet used to show (Whack-a-Mole / Memory Lights / How Fast? / Tic-Tac-Toe, cinema/arcade.js +
   cinema/tictactoe.js) - those files are left in the repo untouched in case you want them back on some
   other cabinet later, but hall.js's "arcade1" dispatch now opens this instead.

   It is the whole arcade-littlejs/ bundle running UNMODIFIED, loaded same-origin in a sandboxed iframe -
   same approach cinema/neogeo.js uses for its emulator, and for the same reason: it's a large, separate
   piece of software with its own keyboard handling, its own save data (it keeps its own high scores in
   localStorage - shared with everything else on this site's origin, so progress persists visit to
   visit), and its own game loop; keeping it in an iframe means none of that can collide with our own
   game's code, and closing the cabinet throws the whole thing away cleanly.
   ========================================================== */
const LittleJSArcade = (() => {
  const cfg = Object.assign({ path: "arcade-littlejs/index.html" }, window.LITTLEJS_ARCADE_CONFIG || {});
  const $ = (r, s) => r.querySelector(s);
  const mk = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstChild; };
  const typing = (t) => !!t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);

  let el = null, open = false, keyHooked = false, fr = null, ready = false;

  const CSS = `
  body.ljsx-open #hint { display: none !important; }
  #ljsx { position: fixed; inset: 0; z-index: 30; display: flex; align-items: center; justify-content: center; padding: 10px; background: rgba(20,12,6,.78); font-family: 'Trebuchet MS','Segoe UI',system-ui,sans-serif; color: #fde6b2; -webkit-user-select: none; user-select: none; }
  #ljsx[hidden] { display: none; }
  #ljsx .card { width: min(1040px, 100%); height: min(720px, 100%); display: flex; flex-direction: column; background: rgba(59,38,22,.97); border: 3px solid #4a7fd6; border-radius: 12px; box-shadow: 0 10px 34px rgba(0,0,0,.55), inset 0 0 0 2px #27406e; padding: 12px 14px 14px; }
  #ljsx header { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; } #ljsx header b { font-size: 19px; } #ljsx header .sub { color: #bcd1f7; font-size: 13px; flex: 1; }
  #ljsx button { font: inherit; cursor: pointer; color: #fde6b2; background: #30508e; border: 2px solid #1c2e52; border-radius: 7px; padding: 6px 12px; box-shadow: 0 2px 0 #14213b; }
  #ljsx button:hover { background: #3c62ab; } #ljsx button:active { transform: translateY(2px); box-shadow: none; }
  #ljsx .screen { position: relative; flex: 1; min-height: 0; background: #0b0e14; border: 2px solid #27406e; border-radius: 8px; overflow: hidden; }
  #ljsx .screen iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; background: #0b0e14; }
  #ljsx .screen .boot { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; text-align: center; padding: 16px; background: #0b0e14; color: #bcd1f7; z-index: 2; }
  #ljsx .screen .boot[hidden] { display: none; }`;

  function build() {
    if (el) return el;
    const st = document.createElement("style"); st.id = "ljsx-css"; st.textContent = CSS; document.head.appendChild(st);
    const root = mk(`<div id="ljsx" role="dialog" aria-modal="true" aria-label="LittleJS Arcade" hidden>
      <div class="card"><header><b>🕹️ LittleJS Arcade</b><span class="sub">50+ games - pick one inside</span><button id="ljsx-bg" title="Networked board games">🎲 Board Games</button><button id="ljsx-vs" title="Head-to-head score battle">⚔️ Versus</button><button id="ljsx-x" title="Back to the Gaming Room (Esc)">✕ Exit</button></header>
        <div class="screen" id="ljsx-screen"><div class="boot" id="ljsx-boot">Loading the arcade…</div></div></div></div>`);
    const host = (window.Cinema && Cinema.ui && Cinema.ui.stage) || document.body;
    host.appendChild(root);
    el = { root, screen: $(root, "#ljsx-screen"), boot: $(root, "#ljsx-boot"), x: $(root, "#ljsx-x"), vs: $(root, "#ljsx-vs"), bg: $(root, "#ljsx-bg") };
    el.x.addEventListener("click", close);
    el.vs.addEventListener("click", () => LittleJSVersus.open());
    el.bg.addEventListener("click", () => BoardGames.open());
    for (const ev of ["mousedown", "wheel", "keyup"]) root.addEventListener(ev, (e) => e.stopPropagation());
    return el;
  }

  function openMachine() {
    build(); if (open) return; open = true; el.root.hidden = false; document.body.classList.add("ljsx-open");
    const g = window.game; if (g && g.input) { g.input.down.clear(); g.input.pressed.clear(); }
    if (!fr) {
      ready = false; el.boot.hidden = false;
      fr = document.createElement("iframe");
      fr.setAttribute("allow", "gamepad; autoplay; fullscreen"); fr.title = "LittleJS Arcade";
      fr.setAttribute("sandbox", "allow-scripts allow-same-origin allow-pointer-lock allow-popups allow-forms");
      fr.addEventListener("load", () => { ready = true; el.boot.hidden = true; });
      el.screen.appendChild(fr);
      fr.src = cfg.path;
      // deliberately NOT auto-focusing the iframe here (unlike a running NeoGeo game) - this is a 50+-game
      // launcher page, not a game already in progress, so Escape / the keyboard should still belong to us
      // until the player actually clicks in to pick and play something, same as any embedded game on the web.
    }
  }
  function close() {
    if (!open) return; open = false; if (el) { el.root.hidden = true; }
    if (LittleJSVersus.isOpen) LittleJSVersus.close();   // never leave a Versus booth orphaned behind a closed cabinet
    if (BoardGames.isOpen) BoardGames.close();
    document.body.classList.remove("ljsx-open");
    // thrown away on every exit, same as the Neo Geo cabinet's emulator - a fresh iframe next visit, nothing
    // left running in the background, and no risk of it ever reaching back into our own game's code.
    if (fr) { try { fr.src = "about:blank"; fr.remove(); } catch (e) { /* gone already */ } fr = null; ready = false; }
  }
  function onKey(e) {
    if (!open || typing(e.target)) return;
    e.stopImmediatePropagation();                                        // the cabinet owns the keyboard: no walking, no hotbar, no inventory, no emotes
    if (e.key === "Escape") { e.preventDefault(); close(); }
  }
  const Gm = Game.prototype, upd = Gm.update;
  Gm.update = function (dt) {
    if (!keyHooked) { keyHooked = true; window.addEventListener("keydown", onKey, true); }
    if (open) { this.input.down.clear(); this.input.pressed.clear(); }
    return upd.call(this, dt);
  };
  const pd = Gm.passDoor; Gm.passDoor = function (dir) { if (open) close(); return pd.call(this, dir); };
  if (CinemaUI && CinemaUI.UI) { const um = Object.getOwnPropertyDescriptor(CinemaUI.UI.prototype, "modal"); Object.defineProperty(CinemaUI.UI.prototype, "modal", { get() { return um.get.call(this) || open; }, configurable: true }); }

  return { open: openMachine, close, get isOpen() { return open; }, cfg, _state: () => ({ open, ready }) };
})();
