"use strict";
/* ==========================================================
   Moonlight Valley — networked 2-player board games, offered from the blue cabinet (cinema/littlejs_arcade.js)
   alongside the LittleJS Arcade and ⚔️ Versus. Of the arcade-littlejs/ bundle's 7 local-2-player board
   games (Chess, Checkers, Connect Four, Dominoes, Reversi, Go, Capture Go), this ships the first one as
   a REAL two-browser networked match, built the same way cinema/tictactoe.js was: a fresh, small,
   hand-written engine of our own (own board state, own rules, own rendering), not a puppeted copy of the
   vendored HTML file - that file only ever expected two people sharing one keyboard, and has no message
   API we could drive moves through even if we wanted to reuse its board/renderer.

     Connect Four is built and networked below. Checkers (and the rest) are the natural next ones to add
     to this same file, following the identical pattern, but aren't built yet - this is deliberately
     shipped as "the first one, proven out" rather than all 7 at once.

   Protocol (channel "c4"; same "a" sub-action / "m" match id convention as cinema/tictactoe.js - see
   that file's header for why the field is never named "t"):
     ch -> ac / dc        challenge / accept / decline
     mv { c: column 0-6 } one dropped disc; mover is derived from the move count, never sent
     rm                   rematch vote (loser drops first; alternate on a draw)
     bye                  left the board
   Both sides replay the exact same list of columns to rebuild the board, so there's nothing to
   "disagree" on - a move is simply rejected if it's out of turn, out of range, or the column is full.
   ========================================================== */
const BoardGames = (() => {
  const cin = Cinema;
  const $ = (r, s) => r.querySelector(s);
  const mk = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstChild; };
  const gm = () => window.game;
  const ID = /^[A-Za-z0-9_-]{1,40}$/;
  const COLS = 7, ROWS = 6;

  const me = () => ({ id: cin.self.id, name: cin.self.name || "You", g: cin.self.gender });
  const peerOf = () => { const L = cin.link; return L && L.peer ? { id: L.peer.id, name: L.peer.name || "Partner", g: L.peer.gender } : null; };
  const online = () => { const L = cin.link; return !!(L && L.open && L.peer); };
  const partnerHere = () => online() && !!cin.remote && cin.remote.where === "gaming";
  const send = (a, extra) => { const L = cin.link; if (!L || !L.open || !match) return false; return L.send("c4", Object.assign({ a, m: match.m }, extra || {})); };

  let el = null, open = false, match = null, invite = null, keyHooked = false;

  const CSS = `
  #bg { position: fixed; inset: 0; z-index: 9500; display: flex; align-items: center; justify-content: center; padding: 10px; background: rgba(10,14,22,.78); font-family: 'Trebuchet MS','Segoe UI',system-ui,sans-serif; color: #e8edf7; -webkit-user-select: none; user-select: none; }
  #bg[hidden] { display: none; }
  #bg .card { width: min(420px, 100%); max-height: 100%; overflow: auto; background: rgba(21,30,48,.97); border: 3px solid #4a7fd6; border-radius: 12px; box-shadow: 0 10px 34px rgba(0,0,0,.55), inset 0 0 0 2px #27406e; padding: 12px 14px 14px; }
  #bg header { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; } #bg header b { font-size: 19px; } #bg header .sub { color: #a9c0ef; font-size: 13px; flex: 1; }
  #bg button { font: inherit; cursor: pointer; color: #e8edf7; background: #30508e; border: 2px solid #1c2e52; border-radius: 7px; padding: 6px 12px; box-shadow: 0 2px 0 #14213b; }
  #bg button:hover:not(:disabled) { background: #3c62ab; } #bg button:active:not(:disabled) { transform: translateY(2px); box-shadow: none; } #bg button:disabled { opacity: .5; cursor: default; }
  #bg button.pri { background: #e8c66a; color: #1c2e52; font-weight: bold; } #bg button.pri:hover:not(:disabled) { background: #f4d98c; }
  #bg .gcard { background: rgba(0,0,0,.22); border: 2px solid #27406e; border-radius: 10px; padding: 10px; display: flex; flex-direction: column; gap: 6px; }
  #bg .gcard h3 { margin: 0; font-size: 16px; } #bg .gcard p { margin: 0; font-size: 12.5px; color: #a9c0ef; }
  #bg .status { text-align: center; font-size: 14px; color: #a9c0ef; min-height: 18px; margin-bottom: 6px; }
  #bg .c4board { display: grid; grid-template-columns: repeat(${COLS}, 1fr); gap: 5px; width: min(340px, 100%); margin: 8px auto; background: #1c2e52; border-radius: 10px; padding: 8px; }
  #bg .c4col { display: flex; flex-direction: column-reverse; gap: 5px; cursor: pointer; }
  #bg .c4cell { aspect-ratio: 1; border-radius: 50%; background: rgba(0,0,0,.35); }
  #bg .c4cell.r { background: #d9534f; } #bg .c4cell.y { background: #f4d98c; }
  #bg .c4cell.win { box-shadow: 0 0 0 3px #fff inset; }
  #bg .c4col.full { cursor: default; }
  #bg .actions { display: flex; gap: 8px; justify-content: center; flex-wrap: wrap; margin-top: 10px; }
  #bg-invite { position: fixed; z-index: 9600; top: 60px; left: 50%; transform: translateX(-50%); width: min(92vw, 440px); display: flex; align-items: center; gap: 10px; padding: 9px 12px; border-radius: 11px; background: rgba(21,30,48,.97); border: 2px solid #e8c66a; color: #e8edf7; font: 14px 'Trebuchet MS', sans-serif; box-shadow: 0 6px 22px rgba(0,0,0,.5); }
  #bg-invite[hidden] { display: none; } #bg-invite span { flex: 1; } #bg-invite button { font: inherit; cursor: pointer; color: #e8edf7; background: #30508e; border: 2px solid #1c2e52; border-radius: 7px; padding: 5px 11px; } #bg-invite button.pri { background: #e8c66a; color: #1c2e52; }`;

  function build() {
    if (el) return el;
    const st = document.createElement("style"); st.id = "bg-css"; st.textContent = CSS; document.head.appendChild(st);
    const root = mk(`<div id="bg" role="dialog" aria-modal="true" aria-label="Board Games" hidden>
      <div class="card"><header><b>🎲 Board Games</b><span class="sub" id="bg-sub"></span><button id="bg-x" title="Leave (Esc)">✕ Exit</button></header>
      <div class="status" id="bg-st"></div><div id="bg-body"></div></div></div>`);
    const inv = mk(`<div id="bg-invite" role="alert" hidden><span></span><button class="pri" data-y>Accept</button><button data-n>Decline</button></div>`);
    const host = (cin.ui && cin.ui.stage) || document.body;
    host.append(root, inv);
    el = { root, sub: $(root, "#bg-sub"), st: $(root, "#bg-st"), body: $(root, "#bg-body"), inv };
    $(root, "#bg-x").addEventListener("click", () => close());
    inv.querySelector("[data-y]").addEventListener("click", () => answerInvite(true));
    inv.querySelector("[data-n]").addEventListener("click", () => answerInvite(false));
    for (const ev of ["mousedown", "wheel", "keyup"]) root.addEventListener(ev, (e) => e.stopPropagation());
    return el;
  }

  /* ---------- Connect Four engine (pure, replayed from `moves`: a list of column indices) ---------- */
  function gridOf(moves) {
    const cols = Array.from({ length: COLS }, () => []);
    for (let i = 0; i < moves.length; i++) { const c = moves[i]; if (cols[c].length < ROWS) cols[c].push(i % 2 === 0 ? "R" : "Y"); }
    return cols;
  }
  function winLineC4(cols) {
    const at = (c, r) => (c >= 0 && c < COLS && r >= 0 && r < ROWS ? cols[c][r] : undefined);
    const dirs = [[1, 0], [0, 1], [1, 1], [1, -1]];
    for (let c = 0; c < COLS; c++) for (let r = 0; r < ROWS; r++) {
      const v = at(c, r); if (!v) continue;
      for (const [dc, dr] of dirs) {
        const line = [[c, r]];
        for (let k = 1; k < 4; k++) { const cc = c + dc * k, rr = r + dr * k; if (at(cc, rr) !== v) break; line.push([cc, rr]); }
        if (line.length === 4) return { who: v, cells: line };
      }
    }
    return null;
  }
  function winnerC4(moves) {
    const cols = gridOf(moves); const w = winLineC4(cols);
    if (w) return w;
    if (moves.length >= COLS * ROWS) return { who: "draw", cells: [] };
    return null;
  }
  function mySymbolC4() { return match.firstIsMe ? "R" : "Y"; }
  function turnIsMineC4() { return !match.done && (match.moves.length % 2 === 0) === match.firstIsMe; }

  function freshMatch(m, firstIsMe, peer, round) { return { game: "c4", m, firstIsMe, peer, moves: [], done: false, rm: { me: false, peer: false }, round: round || 0 }; }

  function render() {
    build();
    if (!match) return renderMenu();
    return renderC4();
  }

  function renderMenu() {
    el.sub.textContent = ""; el.st.textContent = "";
    el.body.innerHTML = "";
    const card = document.createElement("div"); card.className = "gcard";
    card.innerHTML = `<h3>🔴 Connect Four</h3><p>Drop discs, get 4 in a row - head-to-head with your partner.</p>`;
    const btn = document.createElement("button"); btn.className = "pri"; btn.textContent = partnerHere() ? "Challenge" : "Partner not in the room";
    btn.disabled = !partnerHere(); btn.addEventListener("click", () => challengeC4());
    card.appendChild(btn); el.body.appendChild(card);
    const note = document.createElement("p"); note.style.cssText = "font-size:12px;color:#a9c0ef;margin-top:8px;";
    note.textContent = "More board games (Checkers and others) are on the way.";
    el.body.appendChild(note);
  }

  function renderC4() {
    const cols = gridOf(match.moves), w = winnerC4(match.moves);
    el.sub.textContent = `Connect Four vs ${match.peer.name}`;
    el.body.innerHTML = "";
    const board = document.createElement("div"); board.className = "c4board";
    const winCells = w && w.cells ? w.cells.map(([c, r]) => c + "," + r) : [];
    for (let c = 0; c < COLS; c++) {
      const colEl = document.createElement("div"); colEl.className = "c4col" + (cols[c].length >= ROWS ? " full" : "");
      for (let r = 0; r < ROWS; r++) {
        const cell = document.createElement("div"); const v = cols[c][r];
        cell.className = "c4cell" + (v === "R" ? " r" : v === "Y" ? " y" : "") + (winCells.includes(c + "," + r) ? " win" : "");
        colEl.appendChild(cell);
      }
      colEl.addEventListener("click", () => playCol(c));
      board.appendChild(colEl);
    }
    el.body.appendChild(board);
    if (w) {
      match.done = true;
      el.st.textContent = w.who === "draw" ? "It's a draw!" : (w.who === mySymbolC4() ? "You win!" : `${match.peer.name} wins!`);
    } else {
      el.st.textContent = turnIsMineC4() ? "Your drop (" + (mySymbolC4() === "R" ? "🔴" : "🟡") + ")" : `Waiting for ${match.peer.name}…`;
    }
    const act = document.createElement("div"); act.className = "actions"; el.body.appendChild(act);
    if (w) {
      const again = document.createElement("button"); again.className = "pri"; again.textContent = "Play Again";
      again.disabled = match.rm.me; again.addEventListener("click", rematch);
      const leave = document.createElement("button"); leave.textContent = "Return to Gaming Room"; leave.addEventListener("click", () => close());
      act.append(again, leave);
      if (match.rm.me && !match.rm.peer) { const info = document.createElement("div"); info.className = "status"; info.textContent = `Waiting for ${match.peer.name} to agree to a rematch…`; el.body.appendChild(info); }
    } else {
      const leave = document.createElement("button"); leave.textContent = "Leave Board"; leave.addEventListener("click", () => close());
      act.appendChild(leave);
    }
  }

  function playCol(c) {
    if (!match || match.done || !turnIsMineC4()) return;
    const cols = gridOf(match.moves); if (cols[c].length >= ROWS) return;
    match.moves.push(c); send("mv", { c }); render();
  }

  function rematch() {
    match.rm.me = true; send("rm"); render();
    if (match.rm.me && match.rm.peer) startRematch();
  }
  function startRematch() {
    const w = winnerC4(match.moves);
    const firstIsMe = w.who === "draw" ? !match.firstIsMe : w.who !== mySymbolC4();
    const base = match.m.replace(/_r\d+$/, ""), round = match.round + 1;
    match = freshMatch(base + "_r" + round, firstIsMe, match.peer, round);
    render();
  }

  /* ---------- open / menu entry points ---------- */
  function show() { build(); el.root.hidden = false; open = true; document.body.classList.add("bg-open"); const g = gm(); if (g && g.input) { g.input.down.clear(); g.input.pressed.clear(); } }
  function openMenu() { build(); if (!open) show(); render(); }
  function challengeC4() {
    if (!partnerHere() || match) return;
    const m = "c4_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    match = freshMatch(m, true, peerOf()); match.pending = true;
    console.debug("[c4] challenge sent", m);
    send("ch"); show();
    el.sub.textContent = ""; el.st.textContent = `Waiting for ${match.peer.name} to accept…`; el.body.textContent = "";
  }
  function answerInvite(yes) {
    const iv = invite; if (!iv) { hideInvite(); return; }
    invite = null; hideInvite();
    const L = cin.link;
    if (!yes) { if (L && L.open) L.send("c4", { a: "dc", m: iv.m }); return; }
    if (!partnerHere() || match) { if (L && L.open) L.send("c4", { a: "dc", m: iv.m }); return; }
    match = freshMatch(iv.m, false, peerOf()); L.send("c4", { a: "ac", m: iv.m });
    show(); render();
  }
  function showInvite(from) {
    build(); const sp = $(el.inv, "span"); sp.textContent = `${from} challenges you to Connect Four! (Y / N)`; el.inv.hidden = false;
  }
  const hideInvite = () => { if (el) el.inv.hidden = true; };

  function onMsg(m0) {
    if (!m0 || typeof m0 !== "object" || typeof m0.m !== "string" || !ID.test(m0.m)) return;
    const L = cin.link, pe = peerOf(); if (!pe) return;
    switch (m0.a) {
      case "ch": {
        console.debug("[c4] challenge received", m0.m);
        // Only decline if genuinely already in a match - merely having the board open to look around (no
        // `match` yet) must NOT auto-decline an incoming challenge (see cinema/littlejs_versus.js's identical
        // fix for why this was the real bug behind "I can't play with a 2nd player").
        if (match) { console.debug("[c4] auto-declined: already in a match"); L.send("c4", { a: "dc", m: m0.m }); return; }
        invite = { m: m0.m, from: pe.id }; showInvite(pe.name); return;
      }
      case "ac": {
        if (!match || match.m !== m0.m || !match.pending) return;
        match.pending = false; render(); return;
      }
      case "dc": {
        if (!match || match.m !== m0.m) return;
        close(`${pe.name} declined.`); return;
      }
      case "mv": {
        if (!match || match.m !== m0.m || match.done) return;
        if (!Number.isInteger(m0.c) || m0.c < 0 || m0.c >= COLS) return;
        const cols = gridOf(match.moves); if (cols[m0.c].length >= ROWS) return;
        if (turnIsMineC4()) return;                                     // it was MY turn - ignore a stray/duplicate message
        match.moves.push(m0.c); render(); return;
      }
      case "rm": {
        if (!match || match.m !== m0.m) return;
        match.rm.peer = true; render();
        if (match.rm.me && match.rm.peer) startRematch();
        return;
      }
      case "bye": {
        if (invite && invite.m === m0.m) { invite = null; hideInvite(); }
        if (!match || match.m !== m0.m) return;
        close(`${pe.name} left the board.`); return;
      }
    }
  }

  function close(note) {
    if (match && !match.pending) send("bye");
    match = null; invite = null; open = false;
    if (el) { el.root.hidden = true; hideInvite(); }
    document.body.classList.remove("bg-open");
    if (note && window.game) window.game.showMessage(note, 2400);
  }

  function hookLink() {
    const L = cin.link; if (!L || L._bgHooked) return; L._bgHooked = true;
    L.on("c4", onMsg);
    L.on("down", () => { if (match && !match.done) close(); });
  }
  function onKey(e) {
    if (!open && !(invite && el && !el.inv.hidden)) return;
    const t = e.target; if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    if (!open) {
      if (e.key === "y" || e.key === "Y") { e.preventDefault(); answerInvite(true); }
      else if (e.key === "n" || e.key === "N") { e.preventDefault(); answerInvite(false); }
      return;
    }
    e.stopImmediatePropagation();
    if (e.key === "Escape") { e.preventDefault(); close(); }
  }
  const Gm = Game.prototype, upd = Gm.update;
  Gm.update = function (dt) {
    hookLink();
    if (!keyHooked) { keyHooked = true; window.addEventListener("keydown", onKey, true); }
    if (open) { this.input.down.clear(); this.input.pressed.clear(); }
    return upd.call(this, dt);
  };
  const pd = Gm.passDoor; Gm.passDoor = function (dir) { if (open || match || invite) close(); return pd.call(this, dir); };
  if (CinemaUI && CinemaUI.UI) { const um = Object.getOwnPropertyDescriptor(CinemaUI.UI.prototype, "modal"); Object.defineProperty(CinemaUI.UI.prototype, "modal", { get() { return um.get.call(this) || open; }, configurable: true }); }

  return { open: openMenu, close, get isOpen() { return open; }, partnerHere, _state: () => ({ open, match, invite }) };
})();
