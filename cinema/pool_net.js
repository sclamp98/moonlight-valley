"use strict";
/* ==========================================================
   Moonlight Valley — networked 8-ball pool, offered from the pool table in the Gaming Room (hall.js's own
   "pool" act previously always opened minigames/pool/index.html solo, in its built-in local "2 players"
   hotseat mode). This keeps using that exact same vendored engine and its own "2 players" mode UNCHANGED —
   it isn't puppeted or rebuilt - it's simply fed the real shot the OTHER device's player actually took.

   WHY THIS IS SAFE: minigames/pool/script/aim/Aim.js's own header says it plainly - "the game is
   deterministic, so the shot you see is the shot you get" (fixed 1/100s timestep, no RNG anywhere outside
   the AI opponent's training code, which 2-human mode never touches). So instead of streaming positions
   every frame, each device runs the FULL real simulation locally and only ever relays the one thing a turn
   actually is: the shooter's final {angle, power}. The receiving device replays that exact shot through the
   engine's own existing hooks (Aim.angle, stick.setPower(), Aim.shootRequested) and its identical physics
   reproduces the identical result. The vendored files are never edited for this - only Aim.myTurn() (so
   only the correct device's turn can fire a shot) and Stick.prototype.handleInput (to notice the moment a
   real shot fires and relay it) are wrapped from a small script injected into the game's OWN iframe, since
   that iframe can't see this file's Cinema/cin.link objects (only the farm/cinema's own scripts load those,
   not the vendored pool bundle) - postMessage is the bridge either way.

   The engine already auto-starts a fresh rack after a win in 2-human mode (GamePolicy.updateTurnOutcome
   checks AI.finishedSession, which 2-human mode never sets false) and keeps cumulative score on its own
   built-in scoreboard - so there's no "match over / rematch" UI to build here at all, unlike Connect Four.

   Protocol (channel "pool"; same ch/ac/dc/bye convention as cinema/board_games.js):
     ch -> ac / dc     challenge / accept / decline
     shot { a: angle (radians), p: power }      the shooter's final aim, once, right as it's taken
     bye               either side left the table
   ========================================================== */
const PoolNet = (() => {
  const cin = Cinema;
  const gm = () => window.game;
  const ID = /^[A-Za-z0-9_-]{1,40}$/;

  const me = () => ({ id: cin.self.id, name: cin.self.name || "You", g: cin.self.gender });
  const peerOf = () => { const L = cin.link; return L && L.peer ? { id: L.peer.id, name: L.peer.name || "Partner", g: L.peer.gender } : null; };
  const online = () => { const L = cin.link; return !!(L && L.open && L.peer); };
  const partnerHere = () => online() && !!cin.remote && cin.remote.where === "gaming";
  const send = (a, extra) => { const L = cin.link; if (!L || !L.open || !match) return false; return L.send("pool", Object.assign({ a, m: match.m }, extra || {})); };

  let el = null, invite = null, match = null, keyHooked = false, frame = null, onMsg = null, readyTimer = null;

  const CSS = `
  #pn-invite { position: fixed; z-index: 9600; top: 60px; left: 50%; transform: translateX(-50%); width: min(92vw, 440px); display: flex; align-items: center; gap: 10px; padding: 9px 12px; border-radius: 11px; background: rgba(21,30,48,.97); border: 2px solid #e8c66a; color: #e8edf7; font: 14px 'Trebuchet MS', sans-serif; box-shadow: 0 6px 22px rgba(0,0,0,.5); -webkit-user-select: none; user-select: none; }
  #pn-invite[hidden] { display: none; } #pn-invite span { flex: 1; } #pn-invite button { font: inherit; cursor: pointer; color: #e8edf7; background: #30508e; border: 2px solid #1c2e52; border-radius: 7px; padding: 5px 11px; } #pn-invite button.pri { background: #e8c66a; color: #1c2e52; }
  #pn-waiting { position: fixed; z-index: 9050; top: 14px; left: 50%; transform: translateX(-50%); padding: 7px 14px; border-radius: 9px; background: rgba(21,30,48,.92); border: 2px solid #4a7fd6; color: #e8edf7; font: 13px 'Trebuchet MS', sans-serif; }
  #pn-seat { position: fixed; z-index: 9050; top: 14px; right: 14px; padding: 6px 12px; border-radius: 9px; background: rgba(21,30,48,.9); border: 2px solid #e8c66a; color: #ffe9a8; font: 13px 'Trebuchet MS', sans-serif; }`;

  function build() {
    if (el) return el;
    const st = document.createElement("style"); st.id = "pn-css"; st.textContent = CSS; document.head.appendChild(st);
    const mk = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstChild; };
    const inv = mk(`<div id="pn-invite" role="alert" hidden><span></span><button class="pri" data-y>Accept</button><button data-n>Decline</button></div>`);
    document.body.appendChild(inv);
    el = { inv };
    inv.querySelector("[data-y]").addEventListener("click", () => answerInvite(true));
    inv.querySelector("[data-n]").addEventListener("click", () => answerInvite(false));
    return el;
  }

  function showInvite(from) { build(); el.inv.querySelector("span").textContent = `${from} challenges you to a game of pool! (Y / N)`; el.inv.hidden = false; }
  const hideInvite = () => { if (el) el.inv.hidden = true; };

  function challenge() {
    if (!partnerHere() || match) return;
    const m = "pool_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    match = { m, mySeat: 0, peer: peerOf(), pending: true };
    console.debug("[pool] challenge sent", m);
    send("ch");
    const g = gm(); if (g) g.showMessage(`Waiting for ${match.peer.name} to accept the pool table…`, 2400);
  }
  function answerInvite(yes) {
    const iv = invite; if (!iv) { hideInvite(); return; }
    invite = null; hideInvite();
    const L = cin.link;
    if (!yes) { if (L && L.open) L.send("pool", { a: "dc", m: iv.m }); return; }
    if (!partnerHere() || match) { if (L && L.open) L.send("pool", { a: "dc", m: iv.m }); return; }
    match = { m: iv.m, mySeat: 1, peer: peerOf(), pending: false };
    L.send("pool", { a: "ac", m: iv.m });
    startTable();
  }

  /* ---------- open the real vendored game (same as solo play) and bridge it to the network ---------- */
  function startTable() {
    const g = gm(); if (!g || typeof MiniGames === "undefined") { close(); return; }
    MiniGames.open(g, "pool");
    const overlay = document.getElementById("mv-minigame");
    frame = overlay && overlay.querySelector("iframe");
    if (!frame) { close(); return; }
    const seatBanner = document.createElement("div");
    seatBanner.id = "pn-seat"; seatBanner.textContent = "You are Player " + (match.mySeat + 1);
    overlay.appendChild(seatBanner);
    const waiting = document.createElement("div"); waiting.id = "pn-waiting"; waiting.textContent = "Setting up the table…"; overlay.appendChild(waiting);

    onMsg = (e) => {
      if (!frame || e.source !== frame.contentWindow || !e.data) return;
      if (e.data.type === "mv-pool-ready") { waiting.remove(); return; }
      if (e.data.type === "mv-pool-shot" && match) send("shot", { ang: e.data.angle, pw: e.data.power });   // "ang"/"pw", never "a" - "a" is the action-type field itself (see `send`)
      else if (e.data.type === "mv-exit") close();
    };
    window.addEventListener("message", onMsg);

    const seat = match.mySeat;
    const tryInject = () => {
      if (!frame || !frame.contentWindow) return;
      let iw; try { iw = frame.contentWindow; if (!iw.Game || !iw.Game.mainMenu) { readyTimer = setTimeout(tryInject, 150); return; } } catch (e) { readyTimer = setTimeout(tryInject, 150); return; }
      clearTimeout(readyTimer);
      const d = iw.document;
      const starter = d.createElement("script");
      starter.textContent = "AI_ON=false; Game.mainMenu.active=false; GAME_STOPPED=false; setTimeout(function(){ Game.startNewGame(); }, 50);";
      d.body.appendChild(starter);
      const waitForWorld = () => {
        if (!frame || !frame.contentWindow) return;
        const iw2 = frame.contentWindow;
        if (!iw2.Game || !iw2.Game.gameWorld || !iw2.Game.gameWorld.stick || !iw2.Aim || !iw2.Stick) { readyTimer = setTimeout(waitForWorld, 150); return; }
        const bridge = d.createElement("script");
        bridge.textContent = `(function(){
          var MY_SEAT = ${seat};
          var origMyTurn = Aim.myTurn;
          Aim.myTurn = function () { return origMyTurn() && Game.policy && Game.policy.turn === MY_SEAT; };
          var origHandleInput = Stick.prototype.handleInput;
          Stick.prototype.handleInput = function (delta) {
            var p = Game.policy;
            var willShoot = Aim.wheelMode && Aim.shootRequested && this.visible && (typeof KEYBOARD_INPUT_ON === "undefined" || KEYBOARD_INPUT_ON)
              && this.power > 0 && p && !p.turnPlayed && !(typeof AI_ON !== "undefined" && AI_ON && p.turn === AI_PLAYER_NUM);
            if (willShoot && p && p.turn === MY_SEAT) window.parent.postMessage({ type: "mv-pool-shot", angle: Aim.angle, power: this.power }, "*");
            return origHandleInput.call(this, delta);
          };
          window.addEventListener("message", function (e) {
            if (!e.data || e.data.type !== "mv-pool-apply") return;
            var st = Game.gameWorld && Game.gameWorld.stick; if (!st) return;
            st.setPower(e.data.power); Aim.angle = e.data.angle; Aim.shootRequested = true;
          });
          window.parent.postMessage({ type: "mv-pool-ready" }, "*");
        })();`;
        d.body.appendChild(bridge);
      };
      waitForWorld();
    };
    readyTimer = setTimeout(tryInject, 150);
  }

  function onMsg2(m0) {
    if (!m0 || typeof m0 !== "object" || typeof m0.m !== "string" || !ID.test(m0.m)) return;
    const pe = peerOf(); if (!pe) return;
    switch (m0.a) {
      case "ch": {
        console.debug("[pool] challenge received", m0.m);
        if (match) { console.debug("[pool] auto-declined: already at a table"); cin.link.send("pool", { a: "dc", m: m0.m }); return; }
        invite = { m: m0.m, from: pe.id }; showInvite(pe.name); return;
      }
      case "ac": {
        if (!match || match.m !== m0.m || !match.pending) return;
        match.pending = false; startTable(); return;
      }
      case "dc": {
        if (!match || match.m !== m0.m) return;
        match = null; const g = gm(); if (g) g.showMessage(`${pe.name} declined.`, 2200); return;
      }
      case "shot": {
        if (!match || match.m !== m0.m || !frame || !frame.contentWindow) return;
        if (typeof m0.ang !== "number" || typeof m0.pw !== "number" || !isFinite(m0.ang) || !isFinite(m0.pw)) return;
        // trust is anchored here, not just on the sender's own client: a shot only ever applies if MY OWN
        // table's turn actually belongs to the peer's seat - a forged or stray "shot" message sent out of
        // turn (whether malicious or a bug) is silently ignored, exactly like the game's own real rules would.
        let iw; try { iw = frame.contentWindow; if (!iw.Game || !iw.Game.policy) return; } catch (e) { return; }
        const peerSeat = 1 - match.mySeat;
        if (iw.Game.policy.turn !== peerSeat) { console.debug("[pool] ignored an out-of-turn shot message"); return; }
        iw.postMessage({ type: "mv-pool-apply", angle: m0.ang, power: m0.pw }, "*");
        return;
      }
      case "bye": {
        if (invite && invite.m === m0.m) { invite = null; hideInvite(); }
        if (!match || match.m !== m0.m) return;
        const note = `${pe.name} left the table.`;
        match = null; if (typeof MiniGames !== "undefined" && MiniGames.isOpen) MiniGames.close();
        const g = gm(); if (g) g.showMessage(note, 2400); return;
      }
    }
  }

  function close() {
    if (match && !match.pending) send("bye");
    match = null; invite = null; frame = null;
    clearTimeout(readyTimer);
    if (onMsg) { window.removeEventListener("message", onMsg); onMsg = null; }
    const seatBanner = document.getElementById("pn-seat"); if (seatBanner) seatBanner.remove();
    const waiting = document.getElementById("pn-waiting"); if (waiting) waiting.remove();
  }

  function hookLink() {
    const L = cin.link; if (!L || L._poolHooked) return; L._poolHooked = true;
    L.on("pool", onMsg2);
    L.on("down", () => { if (match) close(); });
  }
  function onKey(e) {
    if (!(invite && el && !el.inv.hidden)) return;
    const t = e.target; if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    if (e.key === "y" || e.key === "Y") { e.preventDefault(); answerInvite(true); }
    else if (e.key === "n" || e.key === "N") { e.preventDefault(); answerInvite(false); }
  }
  const Gm = Game.prototype, upd = Gm.update;
  Gm.update = function (dt) {
    hookLink();
    if (!keyHooked) { keyHooked = true; window.addEventListener("keydown", onKey, true); }
    return upd.call(this, dt);
  };
  const pd = Gm.passDoor; Gm.passDoor = function (dir) { if (match || invite) close(); return pd.call(this, dir); };

  // the pool table's own "E" interaction: a networked challenge when the partner's right there, same local solo
  // play as always otherwise (MiniGames.open with no bridging) - this never changes what happens away from a partner.
  const origAct = HallKit.act;
  HallKit.act = (game, spot) => {
    if (spot.act === "pool" && partnerHere() && !match) { challenge(); return; }
    return origAct(game, spot);
  };

  return { challenge, close, partnerHere, get match() { return match; }, get isOpen() { return !!frame; } };
})();
