"""Versus mode (cinema/littlejs_versus.js + cinema/littlejs_versus_games.js): a turn-based score battle
across the 45 score-eligible LittleJS Arcade games, offered from the blue cabinet. Since the underlying
third-party games only ever report an ALL-TIME BEST (see littlejs_versus_games.js's header for why),
Versus reads that same best score a player has when they press "I'm done", not a live per-round score -
this test proves the manifest, the scoreKey reader, and the full challenge -> turn -> turn -> compare
protocol over the (faked) relay, including rejecting a forged/out-of-turn score.
Run: python3 tools/test_littlejs_versus.py
"""
import http.server, os, socketserver, subprocess, sys, threading, time
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
res, errs = [], []
def chk(n, ok, extra=""):
    res.append(bool(ok)); print(("PASS " if ok else "FAIL ") + n, extra if not ok else "")

class H(http.server.SimpleHTTPRequestHandler):
    def __init__(s, *a, **k): super().__init__(*a, directory=ROOT, **k)
    def log_message(s, *a): pass
srv = socketserver.ThreadingTCPServer(("127.0.0.1", 0), H); srv.daemon_threads = True; threading.Thread(target=srv.serve_forever, daemon=True).start()
PORT_STATIC = srv.server_address[1]
BASE = f"http://127.0.0.1:{PORT_STATIC}/index.html"

with sync_playwright() as p:
    b = p.chromium.launch()

    # ---------------- Part A: manifest + score reader + picker gating, single page ----------------
    pg = b.new_page(viewport={"width": 1100, "height": 700})
    pg.on("pageerror", lambda e: errs.append(f"[solo] {e}"))
    pg.on("console", lambda m: errs.append(f"[solo] console: {m.text}") if m.type == "error" else None)
    pg.goto(BASE)
    pg.wait_for_function("typeof game !== 'undefined' && game.player", timeout=15000)
    pg.evaluate("() => { Cinema.ensure(game); }")
    pg.wait_for_timeout(300)

    chk("manifest has exactly the 45 score-eligible games", pg.evaluate("() => LittleJSVersusGames.GAMES.length === 45"))
    chk("every manifest entry has a file, name and scoreKey", pg.evaluate("""() => LittleJSVersusGames.GAMES.every(g => g.file && g.name && g.scoreKey)"""))
    chk("known lower-is-better exceptions are flagged", pg.evaluate("""() => {
        const g = f => LittleJSVersusGames.byFile(f);
        return g('microRacer.html').lowerIsBetter && g('minesweeper.html').lowerIsBetter && g('sudoku.html').lowerIsBetter && g('pool.html').lowerIsBetter && !g('2048.html').lowerIsBetter;
    }"""))
    chk("readBestScore reads a literal key", pg.evaluate("""() => { localStorage.setItem('2048.bestScore', '4096'); return LittleJSVersusGames.readBestScore('2048.bestScore') === 4096; }"""))
    chk("readBestScore walks a dotted JSON-path fallback (mirrors the launcher's own getHighScore)", pg.evaluate("""() => {
        localStorage.removeItem('sokoban.bestLevel'); localStorage.setItem('sokoban', JSON.stringify({ bestLevel: 7 }));
        return LittleJSVersusGames.readBestScore('sokoban.bestLevel') === 7;
    }"""))
    chk("an unplayed game's score reads as null", pg.evaluate("() => LittleJSVersusGames.readBestScore('neverPlayed.bestScore') === null"))

    pg.evaluate("() => game.enterGaming()")
    pg.wait_for_timeout(500)
    pg.evaluate("() => LittleJSArcade.open()")
    pg.wait_for_timeout(300)
    chk("the cabinet shows a Versus button", pg.evaluate("() => !!document.getElementById('ljsx-vs')"))
    pg.click("#ljsx-vs")
    pg.wait_for_timeout(300)
    chk("Versus opens the picker with all 45 games, disabled since no partner is here", pg.evaluate("""() => {
        const cards = document.querySelectorAll('#ljv .gcard'); if (cards.length !== 45) return false;
        return Array.from(cards).every(b => b.disabled);
    }"""))
    chk("the picker explains the partner-required gate", pg.evaluate("() => document.getElementById('ljv-body').textContent.includes('Gaming Room')"))
    pg.evaluate("() => LittleJSVersus.close()")
    pg.wait_for_timeout(150)
    chk("closing hides the Versus booth", pg.evaluate("() => document.getElementById('ljv').hidden"))
    pg.close()
    b.close()

# ---------------- Part B: two real browsers, a full score battle over the (faked) relay ----------------
API_PORT = 8172
GAME_URL = f"http://game.test:{API_PORT}/index.html"
srv2 = subprocess.Popen(["node", os.path.join(ROOT, "tools", "dev_api.js"), str(API_PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
try:
    with sync_playwright() as p:
        b2 = p.chromium.launch()

        def mkplayer(name, g, tag):
            ctx = b2.new_context(viewport={"width": 1200, "height": 800})
            pg = ctx.new_page()
            pg.on("pageerror", lambda e: errs.append(f"[{tag}] {e}"))
            pg.on("console", lambda m: errs.append(f"[{tag}] console: {m.text}") if m.type == "error" and "favicon" not in m.text else None)
            pg.add_init_script(path=os.path.join(ROOT, "tools", "cinema_fake_yt.js"))
            pg.add_init_script(path=os.path.join(ROOT, "tools", "fake_ably.js"))
            pg.goto(GAME_URL)
            pg.wait_for_timeout(1200)
            pg.evaluate("(a) => { Cinema.ensure(game); Cinema.self.name = a[0]; Cinema.self.gender = a[1]; game.enterHome(); }", [name, g])
            pg.wait_for_timeout(900)
            pg.evaluate("() => game.enterGaming()")
            pg.wait_for_timeout(900)
            return pg

        PA = mkplayer("Shuja", "male", "A")
        PB = mkplayer("Aisha", "female", "B")
        code = PA.evaluate("() => Cinema.link.createInvite()")
        PB.evaluate("(c) => Cinema.link.acceptInvite(c)", code)
        okc = False
        for _ in range(40):
            if PA.evaluate("() => !!(Cinema.link && Cinema.link.open)"):
                okc = True; break
            PA.wait_for_timeout(250)
        chk("both players connect over the (faked) relay", okc)
        herec = False
        for _ in range(40):
            if PA.evaluate("() => !!(Cinema.remote && Cinema.remote.where === 'gaming')"):
                herec = True; break
            PA.wait_for_timeout(250)
        chk("A sees B is in the Gaming Room", herec)

        # regression test for the real bug reported live: the cabinet's own CRT screen (arcade/arcade_screen.js's
        # #mv-arcade) renders at z-index 9000. #ljv's open() call was genuinely succeeding, it was just being
        # drawn BEHIND the cabinet (z-index 32 < 9000) - invisible, with no console error, exactly "nothing
        # happens when I click". A hidden-attribute check alone can never catch this class of bug, so this
        # walks through the REAL in-game cabinet (press E, same as a player) and checks what's ACTUALLY on top
        # of the pixel at the booth's own center, not just whether the element exists and is unhidden.
        PA.evaluate("""() => { const s = game.gamingRoom.spots.find(s => s.act === 'arcade1'); game.player.x = s.cx - 15; game.player.y = s.cy - 5; }""")
        PA.wait_for_timeout(200)
        PA.keyboard.press("e")
        PA.wait_for_timeout(500)
        chk("pressing E at the real cabinet opens the CRT screen with the Versus button", PA.evaluate("() => !!document.querySelector('.mva-vs')"))
        PA.click(".mva-vs")
        PA.wait_for_timeout(400)
        chk("Versus is actually visible ON TOP of the cabinet, not just unhidden behind it", PA.evaluate("""() => {
            const el = document.getElementById('ljv'); if (!el || el.hidden) return false;
            const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.left + 20, r.top + 20);
            return !!top && el.contains(top);
        }"""))
        PA.evaluate("() => LittleJSVersus.close(); ArcadeShell.close();")
        PA.wait_for_timeout(300)

        # regression test for the real bug reported live: BOTH players naturally open the new Versus button
        # to look around first (neither has challenged yet) - this must NOT make a challenge auto-decline
        PB.evaluate("() => LittleJSArcade.open()"); PB.wait_for_timeout(200)
        PB.click("#ljsx-vs"); PB.wait_for_timeout(200)
        chk("B can also open the Versus picker just to look, with no match started", PB.evaluate("() => !document.getElementById('ljv').hidden"))

        PA.evaluate("() => LittleJSArcade.open()"); PA.wait_for_timeout(200)
        PA.click("#ljsx-vs"); PA.wait_for_timeout(200)
        chk("with a partner present, A's picker buttons are enabled", not PA.evaluate("() => document.querySelector('#ljv .gcard').disabled"))
        PA.evaluate("""() => { const btns = Array.from(document.querySelectorAll('#ljv .gcard')); const i = btns.findIndex(b => b.textContent.includes('2048')); btns[i].click(); }""")
        PA.wait_for_timeout(400)
        chk("A's challenge shows an invite popup on B's screen naming the game", PB.evaluate("() => !document.getElementById('ljv-invite').hidden && document.querySelector('#ljv-invite span').textContent.includes('2048')"))
        PB.click("#ljv-invite [data-y]")
        PA.wait_for_timeout(400)
        chk("once accepted, it's A's turn (the challenger plays first)", PA.evaluate("() => document.getElementById('ljv-st').textContent === 'Your turn!'"))
        chk("B's screen shows it's waiting for A's turn", PB.evaluate("() => document.getElementById('ljv-body').textContent.includes('Waiting for')"))
        chk("A's turn screen embeds the single chosen game directly (not the full launcher)", "arcade-littlejs/games/2048.html" in (PA.evaluate("() => document.querySelector('#ljv iframe').src") or ""))

        # A "plays" (simulated: the real game would save this itself) and locks in a score
        PA.evaluate("() => localStorage.setItem('2048.bestScore', '5000')")
        PA.wait_for_timeout(1100)  # let the live "current best" readout poll pick it up
        chk("A's live best-score readout updates while playing", "5,000" in PA.evaluate("() => document.getElementById('ljv-best').textContent") or "5000" in PA.evaluate("() => document.getElementById('ljv-best').textContent"))
        PA.click("#ljv button.pri")
        PA.wait_for_timeout(400)
        chk("after A submits, it's B's turn on both screens", PB.evaluate("() => document.getElementById('ljv-st').textContent === 'Your turn!'") and PA.evaluate("() => document.getElementById('ljv-body').textContent.includes('Waiting for')"))

        # a forged "sc" sent while it's genuinely not that client's turn to submit must be ignored
        PA.evaluate("() => Cinema.link.send('ljv', { a: 'sc', m: LittleJSVersus._state().match.m, s: 999999 })")
        PA.wait_for_timeout(300)
        chk("a forged score sent on the wrong turn is ignored (B's turn is unaffected)", PB.evaluate("() => document.getElementById('ljv-st').textContent === 'Your turn!'"))

        PB.evaluate("() => localStorage.setItem('2048.bestScore', '3000')")
        PB.wait_for_timeout(1100)
        PB.click("#ljv button.pri")
        PA.wait_for_timeout(400)
        chk("both sides reach the result screen", "win" in PA.evaluate("() => document.querySelector('#ljv .banner').className") and PB.evaluate("() => !!document.querySelector('#ljv .banner')"))
        chk("the higher score (A, 5000) is declared the winner on both screens", "You win" in PA.evaluate("() => document.querySelector('#ljv .banner').textContent") and "Shuja wins" in PB.evaluate("() => document.querySelector('#ljv .banner').textContent"))

        PA.evaluate("() => LittleJSVersus.close()"); PB.evaluate("() => LittleJSVersus.close()")
        b2.close()
finally:
    srv2.terminate()
    try: srv2.wait(timeout=5)
    except Exception: srv2.kill()

print(f"\n{sum(res)} / {len(res)}")
if errs:
    print("\n-- console/page errors --")
    for e in errs: print(e)
sys.exit(0 if all(res) and not errs else 1)
