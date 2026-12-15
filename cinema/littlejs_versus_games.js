"use strict";
/* ==========================================================
   Moonlight Valley — curated manifest for "⚔️ Versus" mode on the blue cabinet (cinema/littlejs_versus.js).

   WHY THIS EXISTS SEPARATELY FROM arcade-littlejs/games.js:
   That file is the vendored LittleJS Arcade bundle's own catalog (76 entries) and is left completely
   unmodified - it's someone else's open-source project, loaded whole into a sandboxed iframe, and we
   don't parse or `eval` it from the outside (it isn't even in global scope until that iframe's own
   script runs). This file is a small, independent, hand-picked copy of just the fields Versus mode
   needs, for just the games Versus mode can actually judge fairly:

   Of the bundle's 76 games, only these 45 qualify for a score battle:
     - excluded: the 4 off-site games (url set) - cross-origin, so our own page's localStorage can
       never see their score at all.
     - excluded: the 7 real local two-player board games (chess, checkers, connect4, dominoes, reversi,
       go, captureGo) - those get their OWN live move-by-move networked match instead (see
       cinema/littlejs_versus_board.js when that's built), not a "play your turn, then hand off" battle.
     - excluded: 9 bare developer-template demo stubs (game.html, menuGame.html, etc.) - not real games.
     - excluded: 11 single-player games with no persistent scoreKey at all - nothing to compare.
     - the 45 below all set a real scoreKey the LittleJS launcher itself uses for its own high-score
       badges, so Versus mode reads the exact same number the player already sees on that badge.

   IMPORTANT, HONEST LIMITATION (the user was told this plainly and accepted it): a scoreKey is an
   ALL-TIME PERSONAL BEST, not "this run's score" - there is no event in this third-party bundle that
   reports "the game you're playing right now just ended, here's its score" (checked: the only
   postMessage traffic out of that iframe is fullscreen state, nothing about scores). So a Versus match
   can only ever compare "what's your best in this game, right now" before and after your turn, not a
   truly isolated single round. Players submit manually (a "I'm done - lock in my score" button) rather
   than this detecting game-over for them, for the same reason.

   lowerIsBetter: true means a SMALLER number wins (a race/clear/solve TIME, or fewer pool shots).
   Everything else defaults to false (bigger score, more progress, more levels, longer survival = better).
   ========================================================== */
const LittleJSVersusGames = (() => {
  const LOWER_IS_BETTER = new Set([
    "microRacer.bestTime",        // race lap time - faster wins
    "minesweeper.bestTimes.hard",  // clear time - faster wins
    "sudoku.bestTimes.hard",       // solve time - faster wins
    "pool.bestShots",              // fewer shots to clear the table wins
  ]);

  // [file, display name, emoji, scoreKey] - copied straight out of arcade-littlejs/games.js's own
  // entries for these 45 games (same file names, same scoreKeys, so "your best" here IS the same
  // number the big arcade's own badges show).
  const RAW = [
    ["2048.html", "2048", "🔢", "2048.bestScore"],
    ["astroblast.html", "Astroblast", "🌑", "asteroids.bestScore"],
    ["freeThrow.html", "Free Throw", "🏀", "basketball.bestScore"],
    ["brickout.html", "Brickout", "🧱", "breakout.bestScore"],
    ["centibug.html", "Centibug", "🐛", "centipede.bestScore"],
    ["pillars.html", "Pillars", "💎", "columns.bestScore"],
    ["tankCombat.html", "Tank Combat", "🎖️", "TankCombat.bestScore"],
    ["protector.html", "Protector", "🛸", "defender.bestScore"],
    ["drPill.html", "Dr. Pill", "💊", "drMario.bestScore"],
    ["emojiSurvivors.html", "Emoji Survivors", "🧛", "emojiSurvivors.bestTime"],
    ["floppyBird.html", "Floppy Bird", "🐦", "flappyBird.bestScore"],
    ["froggit.html", "Froggit", "🐸", "frogger.bestScore"],
    ["geometryJump.html", "Geometry Jump", "🔺", "geometryDash.bestProgress"],
    ["powerwing.html", "Powerwing", "🚀", "gradius.bestScore"],
    ["jetdash.html", "Jetdash", "🪂", "jetpackDash.bestScore"],
    ["jouster.html", "Jouster", "🦅", "joust.bestScore"],
    ["boomer.html", "Boomer", "🎩", "kaboom.bestScore"],
    ["moonLander.html", "Moon Lander", "🌙", "lunarLander.bestScore"],
    ["matchThree.html", "Match Three", "💠", "match3.bestScore"],
    ["microRacer.html", "Micro Racer", "🏎️", "microRacer.bestTime"],
    ["minesweeper.html", "Minesweeper", "🚩", "minesweeper.bestTimes.hard"],
    ["miniGolf.html", "Mini Golf", "⛳", "miniGolf.bestScore"],
    ["missileDefense.html", "Missile Defense", "🏙️", "missileCommand.bestScore"],
    ["moonbuggy.html", "Moonbuggy", "🌔", "moonPatrol.bestScore"],
    ["mrDrill.html", "Drillman", "⛏️", "mrDriller.bestScore"],
    ["pucMan.html", "Maze Munch", "👻", "pacman.bestScore"],
    ["pegball.html", "Pegball", "🟢", "peggle.bestScore"],
    ["pinball.html", "Pinball", "⚪", "pinball.bestScore"],
    ["plinko.html", "Plinker", "🔵", "plinko.bestScore"],
    ["speedway.html", "Speedway", "🏁", "polePosition.bestScore"],
    ["pool.html", "Pool", "🎱", "pool.bestShots"],
    ["riverStrike.html", "River Strike", "✈️", "riverRaid.bestScore"],
    ["roboRescue.html", "Robo Rescue", "🤖", "robotron.bestScore"],
    ["skiing.html", "Skiing", "⛷️", "skiing.bestScore"],
    ["skyhop.html", "Skyhop", "🦘", "Skyhop.bestScore"],
    ["snake.html", "Snake", "🐍", "snake.bestScore"],
    ["blastman.html", "Blastman", "💣", "Blastman.bestScore"],
    ["bobblePop.html", "Bobble Pop", "🎈", "snood.bestScore"],
    ["sokoban.html", "Sokoban", "📦", "sokoban.bestLevel"],
    ["spaceIntruders.html", "Space Intruders", "👾", "spaceInvaders.bestScore"],
    ["sudoku.html", "Sudoku", "9️⃣", "sudoku.bestTimes.hard"],
    ["spyDriver.html", "Spy Driver", "🕵️", "spyhunter.bestScore"],
    ["tetrix.html", "Tetrix", "🟪", "tetris.bestScore"],
    ["wordly.html", "Wordly", "🅰️", "WordGuess.bestScore"],
    ["zoomi.html", "Zoomi", "🔮", "zuma.bestScore"],
  ];

  const GAMES = RAW.map(([file, name, emoji, scoreKey]) => ({
    file, name, emoji, scoreKey,
    lowerIsBetter: LOWER_IS_BETTER.has(scoreKey),
    isTimeScore: /time/i.test(scoreKey),               // same rule the launcher itself uses for display
  }));
  const BY_FILE = new Map(GAMES.map((g) => [g.file, g]));

  // Mirrors arcade-littlejs/index.html's own getHighScore(g) exactly (see that file for the full
  // rationale comment): try the literal key first, then walk dotted JSON-path prefixes. Reads from
  // THIS page's localStorage, which is the same origin the game ran its iframe in (allow-same-origin),
  // so this sees exactly what the game itself just saved.
  function readBestScore(scoreKey) {
    if (!scoreKey) return null;
    const literal = localStorage.getItem(scoreKey);
    if (literal != null) { const n = parseFloat(literal); if (!isNaN(n)) return n; }
    const parts = scoreKey.split(".");
    for (let i = parts.length - 1; i > 0; i--) {
      const raw = localStorage.getItem(parts.slice(0, i).join("."));
      if (raw == null) continue;
      let v; try { v = JSON.parse(raw); } catch (e) { continue; }
      for (const p of parts.slice(i)) { if (v == null || typeof v !== "object") { v = undefined; break; } v = v[p]; }
      if (typeof v === "string") { const n = parseFloat(v); if (!isNaN(n)) return n; }
      if (typeof v === "number") return v;
    }
    return null;
  }
  function formatTime(t) { const s = t < 0 ? "-" : ""; t = Math.abs(t) | 0; return s + (t / 60 | 0) + ":" + (t % 60 < 10 ? "0" : "") + (t % 60); }
  const fmt = (g, n) => (n == null ? "—" : g.isTimeScore ? formatTime(n) : Math.round(n).toLocaleString());

  return { GAMES, BY_FILE, byFile: (f) => BY_FILE.get(f) || null, readBestScore, fmt, formatTime };
})();
