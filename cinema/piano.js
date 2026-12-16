"use strict";
/* ==========================================================
   Moonlight Valley — the Main Hall piano.
   Sit at the stool next to the piano and press E: the full AutoPiano app (piano-app/, GPL-3.0 - see piano-app/LICENSE)
   opens full screen -- a 61-key piano you play with the keyboard or mouse, a "Demo songs" list that plays itself,
   MIDI + MusicXML players, a key-by-key song list for learning, and a wallpaper switcher.
   It runs in a same-origin iframe through minigames/minigames.js (so its code can't clash with the farm's).
   Esc / the round X closes it and your character stands up again.
   This REPLACES the old two-octave keyboard (and its co-op "piano" relay message): nothing here talks to cinema/relay.js any more.
   ========================================================== */
const Piano = (() => {
  // sit at the stool (the seat nearest the piano's own interact spot), then open the app
  function openAt(game, spot) {
    if (typeof MiniGames === "undefined") { if (game.showMessage) game.showMessage("The piano is out of tune today.", 1600); return; }
    const room = game.inside;
    if (room && room.seats && room.seats.length && !game.seated) {
      let bi = 0, bd = Infinity;
      room.seats.forEach((s, i) => { const d = Math.abs(s.cx - spot.cx); if (d < bd) { bd = d; bi = i; } });
      game.sitHall(bi);
    }
    MiniGames.open(game, "piano", () => { if (game.seated && game.standHall) game.standHall(); });
  }
  const closePiano = () => { if (typeof MiniGames !== "undefined") MiniGames.close(); };
  return { open: openAt, close: closePiano, get isOpen() { return typeof MiniGames !== "undefined" && MiniGames.isOpen; } };
})();
