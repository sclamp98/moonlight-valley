"use strict";
/* ==========================================================
   Moonlight Valley — "Social Hub" mode: the Movie Library / Cinema / Arcade / Piano experience with none of
   the farming game around it. Chosen from the new landing page (profile.js's screenLanding -> Boot mode
   "hub"); the Classic Farm mode is completely untouched and still boots exactly as before.

   What this file does, and nothing more:
     1. Social.enterHub(game) - called once, right after character creation, instead of ever showing the
        outdoor farm: transitions straight into the Main Hall (reusing the existing enterHome() fade -
        no new room code, no map-generation skipped/changed) and hides farming-only HUD (health, energy,
        water-can, hotbar/inventory) with a single body class, the same technique hud.css already uses for
        the hotbar's "peek" state.
     2. The Navigator: a single minimal "Fast Travel" button. Clicking it expands a short list of the
        hall's points of interest (Piano, Arcade, Treadmill, Cinema); clicking a destination (or the
        button again, or anywhere outside it) collapses it back down. Clicking a destination walks you
        there - if it's in a different room it uses the exact same room-switch methods the game already
        uses for E-interactions (enterGaming/leaveGaming/enterCinema), then positions you at that item's
        own interact spot once you arrive.
   ========================================================== */
const Social = (() => {
  let active = false, panel = null, toggleBtn = null, list = null, expanded = false;

  const ITEMS = [
    { id: "piano", label: "🎹 Piano", room: "home", act: "piano" },
    { id: "arcade1", label: "🕹️ Arcade", room: "gaming", act: "arcade1" },
    { id: "treadmill", label: "🏃 Treadmill", room: "gaming", act: "treadmill" },
    { id: "cinema", label: "📺 Cinema", room: "cinema", act: null },
  ];

  function css() {
    if (document.getElementById("soc-css")) return;
    const s = document.createElement("style"); s.id = "soc-css";
    s.textContent = `
    body.social-hub #health, body.social-hub #energy, body.social-hub #can-water, body.social-hub #hotbar { display: none !important; }
    #soc-nav { position: fixed; top: 50%; right: 14px; transform: translateY(-50%); z-index: 20; display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }
    #soc-toggle { cursor: pointer; font: bold 13px 'Trebuchet MS', sans-serif; padding: 8px 13px; border-radius: 20px; border: 2px solid #3b2616;
      background: rgba(20,14,8,.82); color: #f2c94c; box-shadow: 0 2px 0 #3b2616; white-space: nowrap; }
    #soc-toggle:hover { filter: brightness(1.15); } #soc-toggle:active { transform: translateY(1px); box-shadow: none; }
    #soc-list { display: flex; flex-direction: column; gap: 6px; background: rgba(20,14,8,.82); border: 2px solid #5a3c1e; border-radius: 10px; padding: 8px; }
    #soc-list[hidden] { display: none; }
    #soc-list button { cursor: pointer; font: bold 13px 'Trebuchet MS', sans-serif; padding: 7px 12px; border-radius: 7px; border: 2px solid #3b2616;
      background: #f2c94c; color: #3b2616; box-shadow: 0 2px 0 #3b2616; white-space: nowrap; }
    #soc-list button:hover { filter: brightness(1.08); } #soc-list button:active { transform: translateY(1px); box-shadow: none; }
    @media (max-width: 760px) { #soc-nav { top: auto; bottom: 86px; right: 8px; transform: none; } #soc-list button { padding: 6px 9px; font-size: 12px; } }
    `;
    document.head.appendChild(s);
  }

  function setExpanded(v) {
    expanded = v; if (list) list.hidden = !v;
    if (toggleBtn) toggleBtn.textContent = v ? "✕ Close" : "🧭 Fast Travel";
  }

  function buildNav(game) {
    panel = document.createElement("div"); panel.id = "soc-nav";
    toggleBtn = document.createElement("button"); toggleBtn.id = "soc-toggle"; toggleBtn.textContent = "🧭 Fast Travel";
    toggleBtn.addEventListener("click", (e) => { e.stopPropagation(); setExpanded(!expanded); });
    list = document.createElement("div"); list.id = "soc-list"; list.hidden = true;
    for (const it of ITEMS) {
      const b = document.createElement("button"); b.textContent = it.label;
      b.addEventListener("click", (e) => { e.stopPropagation(); setExpanded(false); goTo(game, it); });
      list.appendChild(b);
    }
    panel.append(toggleBtn, list);
    document.body.appendChild(panel);
    document.addEventListener("click", () => { if (expanded) setExpanded(false); });
  }

  function roomOf(game) { return (typeof Cinema !== "undefined" && Cinema.where) ? Cinema.where(game) : "out"; }
  function spotXY(room, act, pw, ph) {
    const s = room && room.spots && room.spots.find((sp) => sp.act === act);
    if (!s) return null;
    return { x: s.x + s.w / 2 - pw / 2, y: s.y + s.h + 4 };
  }
  function settle(game, target) {
    if (!target.act) return;                                       // the cinema nav item: arriving in the room is the whole destination
    const room = target.room === "home" ? game.homeRoom : target.room === "gaming" ? game.gamingRoom : null;
    const xy = room && spotXY(room, target.act, game.player.w, game.player.h);
    if (xy) { game.player.x = xy.x; game.player.y = xy.y; }
  }
  function enterRoom(game, room, from) {
    if (room === "gaming") { if (from === "home") game.enterGaming(); }
    else if (room === "home") { if (from === "gaming") game.leaveGaming(); else if (from === "cinema") game.leaveCinema(); }
    else if (room === "cinema") { if (from === "home") game.enterCinema(); }
  }
  function goTo(game, target) {
    if (game.fade) return;                                          // a transition is already playing - ignore the click rather than queue a conflicting one
    const have = roomOf(game);
    if (have === target.room) { settle(game, target); return; }
    if (have === "gaming" && target.room === "cinema") { game._socPending = { ...target, viaHome: true }; enterRoom(game, "home", have); return; }
    if (have === "cinema" && target.room === "gaming") { game._socPending = { ...target, viaHome: true }; enterRoom(game, "home", have); return; }
    game._socPending = target; enterRoom(game, target.room, have);
  }

  const wrap = (name, fn) => { const o = Game.prototype[name]; Game.prototype[name] = function (...a) { return fn.call(this, o, ...a); }; };
  wrap("update", function (o, dt) {
    const r = o.call(this, dt);
    const pend = this._socPending;
    if (pend && !this.fade) {
      const have = roomOf(this);
      if (pend.viaHome && have === "home") { this._socPending = null; goTo(this, { id: pend.id, label: pend.label, room: pend.room, act: pend.act }); }
      else if (!pend.viaHome && have === pend.room) { settle(this, pend); this._socPending = null; }
    }
    return r;
  });

  function trimControls() {
    const el = document.getElementById("controls"); if (!el) return;
    el.textContent = "WASD move · E interact · K kiss · U hug · H slap · J kneel · G grab (co-op)";
  }

  function enterHub(game) {
    if (active) return; active = true;
    css();
    document.body.classList.add("social-hub");
    trimControls();
    game.enterHome();                                               // the exact same farm-house transition the front door already uses, just triggered immediately
    game.gamingRoom = game.gamingRoom || new HallKit.GamingRoom();   // pre-built (geometry only, no side effects) so Navigator has real coordinates before the first visit
    if (!panel) buildNav(game);
  }

  return { enterHub, get active() { return active; } };
})();
