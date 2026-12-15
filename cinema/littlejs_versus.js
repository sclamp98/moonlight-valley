"use strict";
/* ==========================================================
   Moonlight Valley — "⚔️ Versus" mode for the blue cabinet's LittleJS Arcade (cinema/littlejs_arcade.js).
   Turn-based head-to-head across the 45 single-player LittleJS games that have a real score to compare
   (cinema/littlejs_versus_games.js has the full list + the honest limitation this is built around).

   Flow: pick a game -> challenge your partner -> they accept -> you play your turn in a small embedded
   copy of just that one game -> you press "I'm done" (nothing auto-detects game-over - there's no such
   event from this third-party bundle, see littlejs_versus_games.js's header) -> your partner gets the
   same game for their turn -> once both scores are in, both screens compare them and show a winner.

   Protocol (own channel, "ljv", same conventions as cinema/tictactoe.js - see that file's header for the
   full rationale on why the sub-action field must be "a", never "t"):
     ch  { g: file }      challenge, naming which game            -> ac / dc (accept / decline)
     sc  { s: number }    "I'm done" - my current best for this game, 0..1e9, already resolved (never
                          null/Infinity on the wire - a never-played score is sent as the same sentinel
                          both sides already agree on, see neverPlayed() below)
     bye                  left the booth (forfeits anything in progress)
   Both sides derive "whose turn is it" purely from `phase` ("p1" the challenger's turn, "p2" the
   acceptor's, "done" when both scores are in) plus `firstIsMe` - nothing about turn order is ever sent
   over the wire, so there's nothing for a forged message to lie about; an incoming "sc" is only ever
   accepted when phase says it genuinely was NOT my turn, exactly mirroring tictactoe.js's own
   `if (turnIsMine()) return;` anti-replay guard.
   ========================================================== */
const LittleJSVersus = (() => {
  const cin = Cinema, VG = LittleJSVersusGames;
  const $ = (r, s) => r.querySelector(s);
  const mk = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstChild; };
  const gm = () => window.game;
  const ID = /^[A-Za-z0-9_-]{1,40}$/;
  const SCORE_CAP = 1e9;

  const me = () => ({ id: cin.self.id, name: cin.self.name || "You", g: cin.self.gender });
  const peerOf = () => { const L = cin.link; return L && L.peer ? { id: L.peer.id, name: L.peer.name || "Partner", g: L.peer.gender } : null; };
  const online = () => { const L = cin.link; return !!(L && L.open && L.peer); };
  const partnerHere = () => online() && !!cin.remote && cin.remote.where === "gaming";
  const send = (a, extra) => { const L = cin.link; if (!L || !L.open || !match) return false; return L.send("ljv", Object.assign({ a, m: match.m }, extra || {})); };
  const neverPlayed = (g) => (g.lowerIsBetter ? SCORE_CAP : 0);
  const clampScore = (n) => Math.max(0, Math.min(n, SCORE_CAP));

  let el = null, open = false, match = null, invite = null, keyHooked = false, fr = null, pollTimer = null;

  const CSS = `
  #ljv { position: fixed; inset: 0; z-index: 9500; display: flex; align-items: center; justify-content: center; padding: 10px; background: rgba(10,14,22,.78); font-family: 'Trebuchet MS','Segoe UI',system-ui,sans-serif; color: #e8edf7; -webkit-user-select: none; user-select: none; }
  #ljv[hidden] { display: none; }
  #ljv .card { width: min(760px, 100%); max-height: 100%; overflow: auto; display: flex; flex-direction: column; background: rgba(21,30,48,.97); border: 3px solid #4a7fd6; border-radius: 12px; box-shadow: 0 10px 34px rgba(0,0,0,.55), inset 0 0 0 2px #27406e; padding: 12px 14px 14px; }
  #ljv.playing .card { height: min(640px, 100%); }
  #ljv header { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; } #ljv header b { font-size: 19px; } #ljv header .sub { color: #a9c0ef; font-size: 13px; flex: 1; }
  #ljv button { font: inherit; cursor: pointer; color: #e8edf7; background: #30508e; border: 2px solid #1c2e52; border-radius: 7px; padding: 6px 12px; box-shadow: 0 2px 0 #14213b; }
  #ljv button:hover:not(:disabled) { background: #3c62ab; } #ljv button:active:not(:disabled) { transform: translateY(2px); box-shadow: none; } #ljv button:disabled { opacity: .5; cursor: default; }
  #ljv button.pri { background: #e8c66a; color: #1c2e52; font-weight: bold; } #ljv button.pri:hover:not(:disabled) { background: #f4d98c; }
  #ljv .note { font-size: 12.5px; color: #a9c0ef; margin: 0 0 8px; }
  #ljv .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); gap: 8px; overflow: auto; }
  #ljv .gcard { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 10px 6px; text-align: center; background: rgba(0,0,0,.22); }
  #ljv .gcard .em { font-size: 26px; } #ljv .gcard .nm { font-size: 12px; line-height: 1.2; }
  #ljv .wait { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; text-align: center; min-height: 160px; }
  #ljv .wait .em { font-size: 44px; }
  #ljv .status { text-align: center; font-size: 14px; color: #a9c0ef; min-height: 18px; margin-bottom: 6px; }
  #ljv .turn { display: flex; flex-direction: column; flex: 1; min-height: 0; gap: 8px; }
  #ljv .turn .bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  #ljv .turn .bar .best { font-size: 15px; } #ljv .turn .bar .best b { color: #f4d98c; }
  #ljv .screen { position: relative; flex: 1; min-height: 220px; background: #0b0e14; border: 2px solid #27406e; border-radius: 8px; overflow: hidden; }
  #ljv .screen iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; background: #0b0e14; }
  #ljv .actions { display: flex; gap: 8px; justify-content: center; flex-wrap: wrap; margin-top: 10px; }
  #ljv .vs { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin: 6px 0; }
  #ljv .pc { position: relative; text-align: center; background: rgba(0,0,0,.22); border: 2px solid #27406e; border-radius: 10px; padding: 18px 8px 10px; } #ljv .pc.winner { border-color: #f4d98c; background: rgba(244,217,138,.12); box-shadow: 0 0 14px rgba(244,217,138,.25); }
  #ljv .pc .tag { position: absolute; top: -10px; left: 50%; transform: translateX(-50%); background: #f4d98c; color: #1c2e52; font-size: 12px; font-weight: bold; padding: 1px 10px; border-radius: 9px; white-space: nowrap; }
  #ljv .pc .nm { font-size: 14px; color: #a9c0ef; } #ljv .pc .big { font-size: 24px; font-weight: bold; margin-top: 4px; }
  #ljv .banner { text-align: center; font-size: 30px; font-weight: bold; margin: 2px 0 6px; } #ljv .banner.win { color: #f4d98c; } #ljv .banner.lose { color: #e49a9a; } #ljv .banner.draw { color: #e8edf7; }
  #ljv-invite { position: fixed; z-index: 9600; top: 60px; left: 50%; transform: translateX(-50%); width: min(92vw, 440px); display: flex; align-items: center; gap: 10px; padding: 9px 12px; border-radius: 11px; background: rgba(21,30,48,.97); border: 2px solid #e8c66a; color: #e8edf7; font: 14px 'Trebuchet MS', sans-serif; box-shadow: 0 6px 22px rgba(0,0,0,.5); }
  #ljv-invite[hidden] { display: none; } #ljv-invite span { flex: 1; } #ljv-invite button { font: inherit; cursor: pointer; color: #e8edf7; background: #30508e; border: 2px solid #1c2e52; border-radius: 7px; padding: 5px 11px; } #ljv-invite button.pri { background: #e8c66a; color: #1c2e52; }`;

  function build() {
    if (el) return el;
    const st = document.createElement("style"); st.id = "ljv-css"; st.textContent = CSS; document.head.appendChild(st);
    const root = mk(`<div id="ljv" role="dialog" aria-modal="true" aria-label="Versus" hidden>
      <div class="card">
        <header><b>⚔️ Versus</b><span class="sub" id="ljv-sub"></span><button id="ljv-x" title="Leave Versus (Esc)">✕ Exit</button></header>
        <div class="status" id="ljv-st"></div>
        <div id="ljv-body"></div>
      </div></div>`);
    const inv = mk(`<div id="ljv-invite" role="alert" hidden><span></span><button class="pri" data-y>Accept</button><button data-n>Decline</button></div>`);
    const host = (cin.ui && cin.ui.stage) || document.body;
    host.append(root, inv);
    el = { root, sub: $(root, "#ljv-sub"), st: $(root, "#ljv-st"), body: $(root, "#ljv-body"), inv };
    $(root, "#ljv-x").addEventListener("click", () => close());
    inv.querySelector("[data-y]").addEventListener("click", () => answerInvite(true));
    inv.querySelector("[data-n]").addEventListener("click", () => answerInvite(false));
    for (const ev of ["mousedown", "wheel", "keyup"]) root.addEventListener(ev, (e) => e.stopPropagation());
    return el;
  }

  function isMyTurnNow() {
    if (!match || match.phase === "done") return false;
    return match.phase === "p1" ? match.firstIsMe : !match.firstIsMe;
  }
  function stopPoll() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }
  function destroyFrame() { stopPoll(); if (fr) { try { fr.src = "about:blank"; fr.remove(); } catch (e) {} fr = null; } }

  /* ---------- rendering ---------- */
  function render() {
    build(); el.root.classList.toggle("playing", !!match && !match.pending && match.phase !== "done" && isMyTurnNow());
    if (!match) return renderPicker();
    if (match.pending) return renderWaitingAccept();
    if (match.phase === "done") return renderResult();
    return isMyTurnNow() ? renderMyTurn() : renderWaitingTurn();
  }

  function renderPicker() {
    destroyFrame();
    el.sub.textContent = ""; el.st.textContent = "";
    el.body.innerHTML = "";
    const note = document.createElement("div"); note.className = "note";
    note.textContent = partnerHere()
      ? "Pick a game: your partner plays it right after you, then whoever's current best is better wins. (Compares your ALL-TIME best for that game, not just this round.)"
      : "Your partner needs to be here in the Gaming Room to start a Versus battle.";
    el.body.appendChild(note);
    const grid = document.createElement("div"); grid.className = "grid";
    for (const g of VG.GAMES) {
      const b = document.createElement("button"); b.className = "gcard"; b.disabled = !partnerHere();
      b.innerHTML = `<span class="em">${g.emoji}</span><span class="nm">${g.name}</span>`;
      b.addEventListener("click", () => challenge(g));
      grid.appendChild(b);
    }
    el.body.appendChild(grid);
  }

  function renderWaitingAccept() {
    destroyFrame();
    el.sub.textContent = match.name; el.st.textContent = "";
    el.body.innerHTML = "";
    const w = document.createElement("div"); w.className = "wait";
    w.innerHTML = `<span class="em">${match.emoji}</span><div>Waiting for ${match.peer.name} to accept your ${match.name} challenge…</div>`;
    const cancel = document.createElement("button"); cancel.textContent = "Cancel"; cancel.addEventListener("click", () => close());
    w.appendChild(cancel); el.body.appendChild(w);
  }

  function renderWaitingTurn() {
    destroyFrame();
    el.sub.textContent = match.name; el.st.textContent = "";
    el.body.innerHTML = "";
    const w = document.createElement("div"); w.className = "wait";
    w.innerHTML = `<span class="em">${match.emoji}</span><div>Waiting for ${match.peer.name} to finish their turn at ${match.name}…</div>`;
    const leave = document.createElement("button"); leave.textContent = "Leave Versus"; leave.addEventListener("click", () => close());
    w.appendChild(leave); el.body.appendChild(w);
  }

  function renderMyTurn() {
    el.sub.textContent = match.name; el.st.textContent = "Your turn!";
    el.body.innerHTML = "";
    const wrap = document.createElement("div"); wrap.className = "turn";
    const bar = document.createElement("div"); bar.className = "bar";
    const best = document.createElement("div"); best.className = "best"; best.id = "ljv-best";
    bar.appendChild(best);
    const done = document.createElement("button"); done.className = "pri"; done.textContent = "✅ I'm done — lock in my score";
    done.addEventListener("click", submitTurn);
    bar.appendChild(done);
    wrap.appendChild(bar);
    const screen = document.createElement("div"); screen.className = "screen"; screen.id = "ljv-screen";
    wrap.appendChild(screen);
    const hint = document.createElement("div"); hint.className = "note";
    hint.textContent = "This locks in your all-time best for this game right now, not just what happens this round.";
    wrap.appendChild(hint);
    el.body.appendChild(wrap);

    const refreshBest = () => {
      const n = VG.readBestScore(match.scoreKey);
      best.innerHTML = n == null ? "Current best: <b>not played yet</b>" : `Current best: <b>${VG.fmt(VG.byFile(match.file), n)}</b>`;
    };
    refreshBest();
    stopPoll(); pollTimer = setInterval(refreshBest, 1000);

    if (!fr) {
      fr = document.createElement("iframe");
      fr.setAttribute("allow", "gamepad; autoplay; fullscreen"); fr.title = match.name;
      fr.setAttribute("sandbox", "allow-scripts allow-same-origin allow-pointer-lock allow-popups allow-forms");
      screen.appendChild(fr);
      fr.src = "arcade-littlejs/games/" + match.file;
    }
  }

  function renderResult() {
    destroyFrame();
    el.sub.textContent = match.name;
    const g = VG.byFile(match.file) || match;
    const mine = match.scores.mine, theirs = match.scores.theirs;
    let outcome;
    if (mine === theirs) outcome = "draw";
    else if (g.lowerIsBetter) outcome = mine < theirs ? "win" : "lose";
    else outcome = mine > theirs ? "win" : "lose";
    el.st.textContent = "";
    el.body.innerHTML = "";
    const banner = document.createElement("div"); banner.className = "banner " + outcome;
    banner.textContent = outcome === "draw" ? "It's a draw!" : outcome === "win" ? "You win!" : `${match.peer.name} wins!`;
    el.body.appendChild(banner);
    const vs = document.createElement("div"); vs.className = "vs";
    const pc = (label, val, mine2) => {
      const d = document.createElement("div"); d.className = "pc" + ((outcome === "win") === mine2 && outcome !== "draw" ? " winner" : "");
      if ((outcome === "win") === mine2 && outcome !== "draw") d.innerHTML = `<div class="tag">Winner</div>`;
      d.innerHTML += `<div class="nm">${label}</div><div class="big">${VG.fmt(g, mine2 ? mine : theirs)}</div>`;
      return d;
    };
    vs.append(pc("You", mine, true), pc(match.peer.name, theirs, false));
    el.body.appendChild(vs);
    const act = document.createElement("div"); act.className = "actions";
    const again = document.createElement("button"); again.className = "pri"; again.textContent = "Play Again"; again.addEventListener("click", () => { match = null; render(); });
    const leave = document.createElement("button"); leave.textContent = "Return to Gaming Room"; leave.addEventListener("click", () => close());
    act.append(again, leave); el.body.appendChild(act);
  }

  /* ---------- actions ---------- */
  function submitTurn() {
    if (!match || !isMyTurnNow()) return;
    const raw = VG.readBestScore(match.scoreKey);
    const val = clampScore(raw == null ? neverPlayed(match) : raw);
    match.scores.mine = val;
    send("sc", { s: val });
    match.phase = match.phase === "p1" ? "p2" : "done";
    render();
  }

  function challenge(g) {
    if (!partnerHere() || match) return;
    build(); const m = "ljv_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    match = { m, file: g.file, name: g.name, emoji: g.emoji, scoreKey: g.scoreKey, lowerIsBetter: g.lowerIsBetter, firstIsMe: true, peer: peerOf(), pending: true, phase: "p1", scores: { mine: null, theirs: null } };
    console.debug("[ljv] challenge sent", m, g.file);
    send("ch", { g: g.file });
    show(); render();
  }
  function answerInvite(yes) {
    const iv = invite; if (!iv) { hideInvite(); return; }
    invite = null; hideInvite();
    const L = cin.link;
    if (!yes) { if (L && L.open) L.send("ljv", { a: "dc", m: iv.m }); return; }
    if (!partnerHere() || match) { if (L && L.open) L.send("ljv", { a: "dc", m: iv.m }); return; }
    const g = VG.byFile(iv.file); if (!g) { if (L && L.open) L.send("ljv", { a: "dc", m: iv.m }); return; }
    match = { m: iv.m, file: g.file, name: g.name, emoji: g.emoji, scoreKey: g.scoreKey, lowerIsBetter: g.lowerIsBetter, firstIsMe: false, peer: peerOf(), pending: false, phase: "p1", scores: { mine: null, theirs: null } };
    L.send("ljv", { a: "ac", m: iv.m });
    show(); render();
  }
  function showInvite(from, g) {
    build(); const sp = $(el.inv, "span"); sp.textContent = `${from} challenges you to a ${g.name} score battle! (Y / N)`; el.inv.hidden = false;
  }
  const hideInvite = () => { if (el) el.inv.hidden = true; };

  function onMsg(m0) {
    if (!m0 || typeof m0 !== "object" || typeof m0.m !== "string" || !ID.test(m0.m)) return;
    const L = cin.link, pe = peerOf(); if (!pe) return;
    switch (m0.a) {
      case "ch": {
        console.debug("[ljv] challenge received", m0.m, m0.g);
        // Only decline if genuinely already mid-match (or have a challenge pending ourselves) - merely having
        // the booth open to look around (no `match` yet) must NOT auto-decline an incoming challenge: that
        // silently ate every challenge whenever both players had opened Versus together, which is exactly how
        // two people naturally try out a brand new button - this was the actual "nothing happens" bug.
        if (match) { console.debug("[ljv] auto-declined: already in a match"); L.send("ljv", { a: "dc", m: m0.m }); return; }
        if (typeof m0.g !== "string") { console.debug("[ljv] ignored: bad game field"); return; }
        const g = VG.byFile(m0.g); if (!g) { console.debug("[ljv] ignored: unknown game file", m0.g); return; }
        invite = { m: m0.m, from: pe.id, file: g.file }; showInvite(pe.name, g); return;
      }
      case "ac": {
        if (!match || match.m !== m0.m || !match.pending) return;
        match.pending = false; render(); return;
      }
      case "dc": {
        if (!match || match.m !== m0.m) return;
        close(`${pe.name} declined.`); return;
      }
      case "sc": {
        if (!match || match.m !== m0.m || match.phase === "done") return;
        if (typeof m0.s !== "number" || !isFinite(m0.s) || m0.s < 0 || m0.s > SCORE_CAP) return;
        if (isMyTurnNow()) return;                                   // it's MY turn, not theirs - a score can't have arrived yet
        match.scores.theirs = m0.s;
        match.phase = match.phase === "p1" ? "p2" : "done";
        render(); return;
      }
      case "bye": {
        if (invite && invite.m === m0.m) { invite = null; hideInvite(); }
        if (!match || match.m !== m0.m) return;
        close(`${pe.name} left Versus.`); return;
      }
    }
  }

  /* ---------- open / close ---------- */
  function show() { build(); el.root.hidden = false; open = true; document.body.classList.add("ljv-open"); const g = gm(); if (g && g.input) { g.input.down.clear(); g.input.pressed.clear(); } }
  function openPicker() {
    build();
    if (!open) { show(); }
    render();
  }
  function close(note) {
    if (match && !match.pending) send("bye");
    destroyFrame();
    match = null; invite = null; open = false;
    if (el) { el.root.hidden = true; hideInvite(); }
    document.body.classList.remove("ljv-open");
    if (note && window.game) window.game.showMessage(note, 2400);
  }

  function hookLink() {
    const L = cin.link; if (!L || L._ljvHooked) return; L._ljvHooked = true;
    L.on("ljv", onMsg);
    L.on("down", () => { if (match && !match.pending && match.phase !== "done") close(); });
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

  return { open: openPicker, close, get isOpen() { return open; }, partnerHere, _state: () => ({ open, match, invite }) };
})();
