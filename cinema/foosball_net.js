"use strict";
/* ==========================================================
   Moonlight Valley — networked foosball, offered from the foosball table in the Gaming Room (hall.js's own
   "foosball" act previously always opened minigames/foosball/index.html solo, in its own built-in local
   "2 players" hotseat mode: team 0 on W/S+Space, team 1 on the arrow keys+Enter).

   Unlike pool, foosball is SIMULTANEOUS - both teams can move and dash at the same instant - so replaying
   just "the input that was pressed" on two independently-ticking real-time loops would let tiny timing
   differences compound into visible desync within seconds. So this is HOST-AUTHORITATIVE instead: the
   player who issues the challenge (seat 0) runs the one real simulation, exactly like solo "2 players" mode
   always has, with the guest's own team fed in through `Foosball.touchKeys` - the same already-exposed
   channel the vendored game's own on-screen touch buttons use, so nothing about team-1 control is new. The
   host then streams `Foosball.game` snapshots to the guest at a steady rate; the guest's own copy of the
   same engine never runs its own physics on those frames (minigames/foosball/foosball.js's one added
   `window.__mvFoosballRenderOnly` check - see that file), it only draws whatever snapshot just arrived, so
   there is nothing for two loops to disagree about. The guest's own key presses (arrow keys/Enter, already
   the game's own team-1 scheme) are read right off its iframe and relayed to the host the same way.
   No `<script>` injection into the iframe is needed anywhere here - every door used (`menu`, `start()`,
   `game`, `state`, `keys`, `touchKeys`) was already a `var`-exposed part of Foosball's own public API.

   Protocol (channel "foosball"; same ch/ac/dc/bye convention as cinema/board_games.js and cinema/pool_net.js):
     ch -> ac / dc        challenge / accept / decline
     state { g: snapshot }  host -> guest, Foosball.game, a few times a second
     input { u, d, s }    guest -> host, this instant's up/down/dash for the guest's own team
     bye                  either side left the table
   ========================================================== */
const FoosballNet = (() => {
  const cin = Cinema;
  const gm = () => window.game;
  const ID = /^[A-Za-z0-9_-]{1,40}$/;
  const STATE_HZ = 18;                 // snapshots/sec from host -> guest
  const INPUT_MS = 180;                // guest -> host keepalive, in case a change message is ever lost

  const peerOf = () => { const L = cin.link; return L && L.peer ? { id: L.peer.id, name: L.peer.name || "Partner", g: L.peer.gender } : null; };
  const online = () => { const L = cin.link; return !!(L && L.open && L.peer); };
  const partnerHere = () => online() && !!cin.remote && cin.remote.where === "gaming";
  const send = (a, extra) => { const L = cin.link; if (!L || !L.open || !match) return false; return L.send("foosball", Object.assign({ a, m: match.m }, extra || {})); };

  let el = null, invite = null, match = null, keyHooked = false, frame = null, onMsg = null, readyTimer = null, pollTimer = null;
  let lastSent = { u: false, d: false, s: false }, lastInputAt = 0;

  const CSS = `
  #fn-invite { position: fixed; z-index: 9600; top: 60px; left: 50%; transform: translateX(-50%); width: min(92vw, 440px); display: flex; align-items: center; gap: 10px; padding: 9px 12px; border-radius: 11px; background: rgba(21,30,48,.97); border: 2px solid #e8c66a; color: #e8edf7; font: 14px 'Trebuchet MS', sans-serif; box-shadow: 0 6px 22px rgba(0,0,0,.5); -webkit-user-select: none; user-select: none; }
  #fn-invite[hidden] { display: none; } #fn-invite span { flex: 1; } #fn-invite button { font: inherit; cursor: pointer; color: #e8edf7; background: #30508e; border: 2px solid #1c2e52; border-radius: 7px; padding: 5px 11px; } #fn-invite button.pri { background: #e8c66a; color: #1c2e52; }
  #fn-waiting { position: fixed; z-index: 9050; top: 14px; left: 50%; transform: translateX(-50%); padding: 7px 14px; border-radius: 9px; background: rgba(21,30,48,.92); border: 2px solid #4a7fd6; color: #e8edf7; font: 13px 'Trebuchet MS', sans-serif; }
  #fn-seat { position: fixed; z-index: 9050; top: 14px; right: 14px; padding: 6px 12px; border-radius: 9px; background: rgba(21,30,48,.9); border: 2px solid #e8c66a; color: #ffe9a8; font: 13px 'Trebuchet MS', sans-serif; }`;

  function build() {
    if (el) return el;
    const st = document.createElement("style"); st.id = "fn-css"; st.textContent = CSS; document.head.appendChild(st);
    const mk = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstChild; };
    const inv = mk(`<div id="fn-invite" role="alert" hidden><span></span><button class="pri" data-y>Accept</button><button data-n>Decline</button></div>`);
    document.body.appendChild(inv);
    el = { inv };
    inv.querySelector("[data-y]").addEventListener("click", () => answerInvite(true));
    inv.querySelector("[data-n]").addEventListener("click", () => answerInvite(false));
    return el;
  }

  function showInvite(from) { build(); el.inv.querySelector("span").textContent = `${from} challenges you to foosball! (Y / N)`; el.inv.hidden = false; }
  const hideInvite = () => { if (el) el.inv.hidden = true; };

  function challenge() {
    if (!partnerHere() || match) return;
    const m = "fb_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    match = { m, mySeat: 0, peer: peerOf(), pending: true };
    console.debug("[foosball] challenge sent", m);
    send("ch");
    const g = gm(); if (g) g.showMessage(`Waiting for ${match.peer.name} to accept foosball…`, 2400);
  }
  function answerInvite(yes) {
    const iv = invite; if (!iv) { hideInvite(); return; }
    invite = null; hideInvite();
    const L = cin.link;
    if (!yes) { if (L && L.open) L.send("foosball", { a: "dc", m: iv.m }); return; }
    if (!partnerHere() || match) { if (L && L.open) L.send("foosball", { a: "dc", m: iv.m }); return; }
    match = { m: iv.m, mySeat: 1, peer: peerOf(), pending: false };
    L.send("foosball", { a: "ac", m: iv.m });
    startTable();
  }

  function startTable() {
    const g = gm(); if (!g || typeof MiniGames === "undefined") { close(); return; }
    MiniGames.open(g, "foosball");
    const overlay = document.getElementById("mv-minigame");
    frame = overlay && overlay.querySelector("iframe");
    if (!frame) { close(); return; }
    const seatBanner = document.createElement("div");
    seatBanner.id = "fn-seat"; seatBanner.textContent = "You are Player " + (match.mySeat + 1) + " (" + (match.mySeat === 0 ? "left" : "right") + ")";
    overlay.appendChild(seatBanner);
    const waiting = document.createElement("div"); waiting.id = "fn-waiting";
    waiting.textContent = match.mySeat === 0 ? "Setting up the table…" : "Waiting for the host to kick off…";
    overlay.appendChild(waiting);

    onMsg = (e) => {
      if (!frame || e.source !== frame.contentWindow || !e.data) return;
      if (e.data.type === "mv-exit") close();
    };
    window.addEventListener("message", onMsg);

    const seat = match.mySeat;
    const tryReady = () => {
      if (!frame || !frame.contentWindow) return;
      let iw; try { iw = frame.contentWindow; if (!iw.Foosball) { readyTimer = setTimeout(tryReady, 150); return; } } catch (e) { readyTimer = setTimeout(tryReady, 150); return; }
      clearTimeout(readyTimer);
      if (seat === 0) {
        iw.Foosball.menu.mode = 1;                       // "2 players" - team 1 (the guest) is fed through touchKeys, same channel the game's own on-screen buttons use
        iw.Foosball.start();
        waiting.remove();
        pollTimer = setInterval(() => hostTick(iw), Math.round(1000 / STATE_HZ));
      } else {
        iw.__mvFoosballRenderOnly = true;                // never run physics here - only draw what the host sends (see the file header)
        pollTimer = setInterval(() => guestTick(iw), INPUT_MS);
      }
    };
    readyTimer = setTimeout(tryReady, 150);
  }

  /* ---------- host: stream state out, read the guest's team-1 input in ---------- */
  function hostTick(iw) {
    if (!iw.Foosball || iw.Foosball.state !== "play" || !iw.Foosball.game) return;
    send("state", { g: iw.Foosball.game });
  }
  function applyGuestInput(iw, inp) {
    const tk = iw.Foosball.touchKeys; if (!tk) return;
    tk.p2up = !!inp.u; tk.p2dn = !!inp.d; tk.p2dash = !!inp.s;
  }

  /* ---------- guest: read its own key state out, draw whatever snapshot just arrived ---------- */
  function guestTick(iw) {
    if (!iw.Foosball) return;
    const k = iw.Foosball.keys || {}, tk = iw.Foosball.touchKeys || {};
    const cur = { u: !!(k.arrowup || tk.p2up), d: !!(k.arrowdown || tk.p2dn), s: !!(k.enter || tk.p2dash) };
    const changed = cur.u !== lastSent.u || cur.d !== lastSent.d || cur.s !== lastSent.s;
    const now = performance.now();
    if (changed || now - lastInputAt > 900) { lastSent = cur; lastInputAt = now; send("input", { u: cur.u, d: cur.d, s: cur.s }); }
  }

  function onMsg2(m0) {
    if (!m0 || typeof m0 !== "object" || typeof m0.m !== "string" || !ID.test(m0.m)) return;
    const pe = peerOf(); if (!pe) return;
    switch (m0.a) {
      case "ch": {
        console.debug("[foosball] challenge received", m0.m);
        if (match) { console.debug("[foosball] auto-declined: already at a table"); cin.link.send("foosball", { a: "dc", m: m0.m }); return; }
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
      case "state": {
        if (!match || match.m !== m0.m || match.mySeat !== 1 || !frame || !frame.contentWindow || !m0.g || typeof m0.g !== "object") return;
        let iw; try { iw = frame.contentWindow; if (!iw.Foosball) return; } catch (e) { return; }
        const w = document.getElementById("fn-waiting"); if (w) w.remove();
        iw.Foosball.game = m0.g;
        if (iw.Foosball.state !== "play") iw.Foosball.state = "play";
        return;
      }
      case "input": {
        if (!match || match.m !== m0.m || match.mySeat !== 0 || !frame || !frame.contentWindow) return;
        let iw; try { iw = frame.contentWindow; if (!iw.Foosball) return; } catch (e) { return; }
        applyGuestInput(iw, { u: !!m0.u, d: !!m0.d, s: !!m0.s });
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
    clearTimeout(readyTimer); clearInterval(pollTimer); pollTimer = null;
    lastSent = { u: false, d: false, s: false }; lastInputAt = 0;
    if (onMsg) { window.removeEventListener("message", onMsg); onMsg = null; }
    const seatBanner = document.getElementById("fn-seat"); if (seatBanner) seatBanner.remove();
    const waiting = document.getElementById("fn-waiting"); if (waiting) waiting.remove();
  }

  function hookLink() {
    const L = cin.link; if (!L || L._fbHooked) return; L._fbHooked = true;
    L.on("foosball", onMsg2);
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

  const origAct = HallKit.act;
  HallKit.act = (game, spot) => {
    if (spot.act === "foosball" && partnerHere() && !match) { challenge(); return; }
    return origAct(game, spot);
  };

  return { challenge, close, partnerHere, get match() { return match; }, get isOpen() { return !!frame; } };
})();
