"use strict";
/* ==========================================================
   Moonlight Valley — arcade cabinet mini-game #4: Tic-Tac-Toe, solo (vs a simple computer opponent) or
   head-to-head with your co-op partner. A separate, self-contained module (own overlay, own tiny network
   protocol) rather than wedged into cinema/arcade.js's Whack-a-Mole/Memory Lights/How Fast? engine: those
   three all work by both players simulating the SAME seeded schedule independently and comparing a final
   score: it's a great fit for a timed reflex game, but a turn-based game like this needs moves exchanged
   live, one at a time, which is a different shape entirely. It's offered from the same Arcade cabinet menu
   (cinema/arcade.js's showMenu() adds one more game card for it) and rides the exact same generic co-op
   link (cinema/relay.js / cinema/net.js), just with its own message type, "ttt".

   Protocol (all messages sent as link.send("ttt", {...}); "a" = the sub-action, "m" = match id):
     ch  (challenge) -> ac / dc (accept / decline)
     mv  { i: cell 0-8 }         one move; the mover is whoever's turn it is, derived from the move count
     rm  (rematch vote)         after a rematch both sides agree, the LOSER (or either, on a draw) goes first
     bye                        left the board
   NOTE: the sub-action field is named "a", never "t" - cinema/net.js's Link wraps every send in its own
   envelope with a "t" field holding the CHANNEL name ("ttt" here), so a payload field also called "t"
   gets silently clobbered by the transport itself (cinema/arcade.js's header has the same note about "f").
   Both clients replay the exact same list of moves to build the board, so there's nothing to "disagree" on;
   a move is simply rejected (silently ignored) if it's out of turn, out of range, or on an occupied cell.
   ========================================================== */
const TicTacToe = (() => {
  const cin = Cinema;
  const $ = (r, s) => r.querySelector(s);
  const mk = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstChild; };
  const gm = () => window.game;

  const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
  function winnerOf(board) {                                            // board: 9 cells, "" | "X" | "O"  ->  "X" | "O" | "draw" | null (still playing)
    for (const [a, b, c] of LINES) if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a];
    return board.every((c) => c) ? "draw" : null;
  }
  function bestMove(board, me, them) {                                  // a simple, non-perfect-but-sharp AI: win > block > center > corner > any
    const empty = () => board.map((c, i) => (c ? -1 : i)).filter((i) => i >= 0);
    const tryWin = (mark) => { for (const i of empty()) { board[i] = mark; const w = winnerOf(board); board[i] = ""; if (w === mark) return i; } return -1; };
    let i = tryWin(me); if (i >= 0) return i;
    i = tryWin(them); if (i >= 0) return i;
    if (!board[4]) return 4;
    const corners = [0, 2, 6, 8].filter((c) => !board[c]); if (corners.length) return corners[Math.floor(Math.random() * corners.length)];
    const rest = empty(); return rest[Math.floor(Math.random() * rest.length)];
  }

  /* ---------- identities (mirrors cinema/arcade.js) ---------- */
  const me = () => ({ id: cin.self.id, name: cin.self.name || "You", g: cin.self.gender });
  const peerOf = () => { const L = cin.link; return L && L.peer ? { id: L.peer.id, name: L.peer.name || "Partner", g: L.peer.gender } : null; };
  const online = () => { const L = cin.link; return !!(L && L.open && L.peer); };
  const partnerHere = () => online() && !!cin.remote && cin.remote.where === "gaming";
  const send = (a, extra) => { const L = cin.link; if (!L || !L.open || !match) return false; return L.send("ttt", Object.assign({ a, m: match.m }, extra || {})); };
  const ID = /^[A-Za-z0-9_-]{1,40}$/;

  let el = null, open = false, match = null, invite = null, keyHooked = false;

  const CSS = `
  #ttt { position: fixed; inset: 0; z-index: 31; display: flex; align-items: center; justify-content: center; padding: 10px; background: rgba(20,12,6,.72); font-family: 'Trebuchet MS','Segoe UI',system-ui,sans-serif; color: #fde6b2; -webkit-user-select: none; user-select: none; }
  #ttt[hidden] { display: none; }
  #ttt .card { width: min(380px, 100%); background: rgba(59,38,22,.97); border: 3px solid #a8693a; border-radius: 12px; box-shadow: 0 10px 34px rgba(0,0,0,.55), inset 0 0 0 2px #3b2616; padding: 12px 14px 14px; }
  #ttt header { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; } #ttt header b { font-size: 19px; } #ttt header .sub { color: #d9b98a; font-size: 13px; flex: 1; }
  #ttt button { font: inherit; cursor: pointer; color: #fde6b2; background: #6b4326; border: 2px solid #3b2616; border-radius: 7px; padding: 6px 12px; box-shadow: 0 2px 0 #2a1a0e; }
  #ttt button:hover:not(:disabled) { background: #7d5230; } #ttt button:active:not(:disabled) { transform: translateY(2px); box-shadow: none; } #ttt button:disabled { opacity: .5; cursor: default; }
  #ttt button.pri { background: #a8693a; color: #2a1a0e; font-weight: bold; } #ttt button.pri:hover:not(:disabled) { background: #bd7a46; }
  #ttt .board { display: grid; grid-template-columns: repeat(3, 1fr); gap: 7px; width: min(260px, 100%); margin: 8px auto; }
  #ttt .cell { aspect-ratio: 1; font-size: 38px; font-weight: bold; background: rgba(0,0,0,.22); border: 2px solid #5a3a22; border-radius: 9px; }
  #ttt .cell.x { color: #f4bf57; } #ttt .cell.o { color: #8ab4f8; } #ttt .cell.win { background: rgba(244,191,87,.22); border-color: #f4bf57; }
  #ttt .status { text-align: center; font-size: 14px; color: #d9b98a; min-height: 18px; margin-bottom: 6px; }
  #ttt .actions { display: flex; gap: 8px; justify-content: center; flex-wrap: wrap; margin-top: 10px; }
  #ttt-invite { position: fixed; z-index: 46; top: 60px; left: 50%; transform: translateX(-50%); width: min(92vw, 420px); display: flex; align-items: center; gap: 10px; padding: 9px 12px; border-radius: 11px; background: rgba(59,38,22,.95); border: 2px solid #e8c66a; color: #fde6b2; font: 14px 'Trebuchet MS', sans-serif; box-shadow: 0 6px 22px rgba(0,0,0,.5); }
  #ttt-invite[hidden] { display: none; } #ttt-invite span { flex: 1; } #ttt-invite button { font: inherit; cursor: pointer; color: #fde6b2; background: #6b4326; border: 2px solid #3b2616; border-radius: 7px; padding: 5px 11px; } #ttt-invite button.pri { background: #a8693a; color: #2a1a0e; }`;

  function build() {
    if (el) return el;
    const st = document.createElement("style"); st.id = "ttt-css"; st.textContent = CSS; document.head.appendChild(st);
    const root = mk(`<div id="ttt" role="dialog" aria-modal="true" aria-label="Tic-Tac-Toe" hidden>
      <div class="card"><header><b>Tic-Tac-Toe</b><span class="sub" id="ttt-sub"></span><button id="ttt-x" title="Leave (Esc)">✕ Exit</button></header>
      <div class="status" id="ttt-st"></div><div class="board" id="ttt-board"></div><div class="actions" id="ttt-act"></div></div></div>`);
    const inv = mk(`<div id="ttt-invite" role="alert" hidden><span></span><button class="pri" data-y>Accept</button><button data-n>Decline</button></div>`);
    const host = (cin.ui && cin.ui.stage) || document.body;
    host.append(root, inv);
    el = { root, sub: $(root, "#ttt-sub"), st: $(root, "#ttt-st"), board: $(root, "#ttt-board"), act: $(root, "#ttt-act"), inv };
    $(root, "#ttt-x").addEventListener("click", close);
    inv.querySelector("[data-y]").addEventListener("click", () => answerInvite(true));
    inv.querySelector("[data-n]").addEventListener("click", () => answerInvite(false));
    for (const ev of ["mousedown", "wheel", "keyup"]) root.addEventListener(ev, (e) => e.stopPropagation());
    return el;
  }

  /* ---------- a match: { m, vsAI, mySymbol, peerSymbol, moves:[cell,...], firstIsMe, peer, done, winLine } ---------- */
  function freshMatch(m, vsAI, firstIsMe, peer, round) {
    return { m, vsAI, firstIsMe, peer, moves: [], done: false, rm: { me: false, peer: false }, round: round || 0 };
  }
  function boardOf(moves) { const b = Array(9).fill(""); let turn0 = "X"; for (let i = 0; i < moves.length; i++) b[moves[i]] = i % 2 === 0 ? "X" : "O"; return b; }
  function winLine(board) { for (const line of LINES) { const [a, b, c] = line; if (board[a] && board[a] === board[b] && board[a] === board[c]) return line; } return null; }
  function mySymbol() { return match.firstIsMe ? "X" : "O"; }
  function turnIsMine() { return !match.done && (match.moves.length % 2 === 0) === match.firstIsMe; }

  function render() {
    build();
    const board = boardOf(match.moves), w = winnerOf(board), line = w && w !== "draw" ? winLine(board) : null;
    el.sub.textContent = match.vsAI ? "vs Computer" : `vs ${match.peer.name}`;
    el.board.textContent = "";
    for (let i = 0; i < 9; i++) {
      const b = document.createElement("button"); b.className = "cell" + (board[i] === "X" ? " x" : board[i] === "O" ? " o" : "") + (line && line.includes(i) ? " win" : "");
      b.textContent = board[i]; b.disabled = !!board[i] || !!w || !turnIsMine();
      b.addEventListener("click", () => playCell(i));
      el.board.appendChild(b);
    }
    if (w) {
      match.done = true;
      el.st.textContent = w === "draw" ? "It's a draw!" : (w === mySymbol() ? "You win!" : (match.vsAI ? "The computer wins!" : `${match.peer.name} wins!`));
    } else {
      el.st.textContent = turnIsMine() ? "Your move (" + mySymbol() + ")" : (match.vsAI ? "Computer is thinking…" : `Waiting for ${match.peer.name}…`);
    }
    el.act.textContent = "";
    if (w) {
      const again = document.createElement("button"); again.className = "pri"; again.textContent = "Play Again";
      again.disabled = !match.vsAI && match.rm.me;
      again.addEventListener("click", rematch);
      const leave = document.createElement("button"); leave.textContent = "Return to Gaming Room"; leave.addEventListener("click", close);
      el.act.append(again, leave);
      if (!match.vsAI && match.rm.me && !match.rm.peer) { const info = document.createElement("div"); info.className = "status"; info.style.marginTop = "4px"; info.textContent = `Waiting for ${match.peer.name} to agree to a rematch…`; el.act.appendChild(info); }
    }
    if (match.vsAI && !w && !turnIsMine()) setTimeout(aiMove, 450);
  }

  function playCell(i) {
    if (!turnIsMine() || match.done) return;
    const board = boardOf(match.moves); if (board[i] || winnerOf(board)) return;
    match.moves.push(i);
    if (!match.vsAI) send("mv", { i });
    render();
  }
  function aiMove() {
    if (!match || match.vsAI !== true || match.done) return;
    const board = boardOf(match.moves); if (winnerOf(board)) return;
    const mySym = match.firstIsMe ? "O" : "X", theirSym = match.firstIsMe ? "X" : "O";
    const i = bestMove(board, mySym, theirSym); if (i == null || i < 0) return;
    match.moves.push(i); render();
  }

  function rematch() {
    if (match.vsAI) { match = freshMatch("solo_" + Date.now(), true, !match.firstIsMe, null); build(); show(); render(); return; }
    match.rm.me = true; send("rm"); render();
    if (match.rm.me && match.rm.peer) startRematch();
  }
  function startRematch() {
    // the loser goes first next round; on a draw, simply alternate who started - both sides compute this the same way with no coin flip,
    // since each side's own match.firstIsMe is already the exact complement of the other's. The new match id is derived purely from
    // shared state (the original base id + a round counter both sides increment in lockstep) - never from a local clock, which could
    // disagree between the two machines and leave both players silently talking past each other.
    const w = winnerOf(boardOf(match.moves));
    const firstIsMe = w === "draw" ? !match.firstIsMe : w !== mySymbol();
    const base = match.m.replace(/_r\d+$/, ""), round = match.round + 1;
    match = freshMatch(base + "_r" + round, false, firstIsMe, match.peer, round);
    render();
  }

  /* ---------- open / menu entry points (called from cinema/arcade.js) ---------- */
  function show() { build(); el.root.hidden = false; open = true; document.body.classList.add("arc-open"); const g = gm(); if (g && g.input) { g.input.down.clear(); g.input.pressed.clear(); } }
  function startSolo() {
    build(); match = freshMatch("solo_" + Date.now(), true, true, null); show(); render();
  }
  function challenge() {
    if (!partnerHere()) return;
    build(); const m = "ttt_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    match = freshMatch(m, false, true, peerOf()); match.pending = true;
    send("ch"); show(); el.sub.textContent = ""; el.st.textContent = `Waiting for ${match.peer.name} to accept…`; el.board.textContent = ""; el.act.textContent = "";
  }
  function answerInvite(yes) {
    const iv = invite; if (!iv) { hideInvite(); return; }
    invite = null; hideInvite();
    const L = cin.link;
    if (!yes) { if (L && L.open) L.send("ttt", { a: "dc", m: iv.m }); return; }
    if (!partnerHere() || open) { if (L && L.open) L.send("ttt", { a: "dc", m: iv.m }); return; }
    match = freshMatch(iv.m, false, false, peerOf()); L.send("ttt", { a: "ac", m: iv.m });
    show(); render();
  }
  function showInvite(from) {
    build(); const sp = $(el.inv, "span"); sp.textContent = `${from} challenges you to Tic-Tac-Toe! (Y / N)`; el.inv.hidden = false;
  }
  const hideInvite = () => { if (el) el.inv.hidden = true; };

  function onMsg(m0) {
    if (!m0 || typeof m0 !== "object" || typeof m0.m !== "string" || !ID.test(m0.m)) return;
    const L = cin.link, pe = peerOf(); if (!pe) return;
    switch (m0.a) {
      case "ch": {
        if (open) { L.send("ttt", { a: "dc", m: m0.m }); return; }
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
        if (!Number.isInteger(m0.i) || m0.i < 0 || m0.i > 8) return;
        const board = boardOf(match.moves);
        if (board[m0.i] || winnerOf(board)) return;                            // reject an out-of-turn / illegal move rather than trust it
        if (turnIsMine()) return;                                              // it was MY turn, not theirs - ignore a stray/duplicate message
        match.moves.push(m0.i); render(); return;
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
    if (match && !match.vsAI) send("bye");
    match = null; invite = null; open = false;
    if (el) { el.root.hidden = true; hideInvite(); }
    document.body.classList.remove("arc-open");
    if (note && window.game) window.game.showMessage(note, 2400);
  }

  function hookLink() {
    const L = cin.link; if (!L || L._tttHooked) return; L._tttHooked = true;
    L.on("ttt", onMsg);
    L.on("down", () => { if (match && !match.vsAI && !match.done) { close(); } });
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

  return { startSolo, challenge, close, get isOpen() { return open; }, partnerHere, _state: () => ({ open, match, invite }) };
})();
