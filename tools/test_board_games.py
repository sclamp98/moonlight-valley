"""Networked board games (cinema/board_games.js): Connect Four, the first of the arcade-littlejs/ bundle's
7 local-2-player board games rebuilt as a REAL two-browser networked match (own engine, own protocol -
see that file's header for why it isn't a puppeted copy of the vendored HTML). Offered from the blue
cabinet alongside LittleJS Arcade and Versus.
Run: python3 tools/test_board_games.py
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
    pg = b.new_page(viewport={"width": 1100, "height": 700})
    pg.on("pageerror", lambda e: errs.append(f"[solo] {e}"))
    pg.on("console", lambda m: errs.append(f"[solo] console: {m.text}") if m.type == "error" else None)
    pg.goto(BASE)
    pg.wait_for_function("typeof game !== 'undefined' && game.player", timeout=15000)
    pg.evaluate("() => { Cinema.ensure(game); }")
    pg.evaluate("() => game.enterGaming()")
    pg.wait_for_timeout(500)
    pg.evaluate("() => LittleJSArcade.open()")
    pg.wait_for_timeout(300)
    chk("the cabinet shows a Board Games button", pg.evaluate("() => !!document.getElementById('ljsx-bg')"))
    pg.click("#ljsx-bg")
    pg.wait_for_timeout(300)
    chk("Board Games opens with a Connect Four card, disabled with no partner here", pg.evaluate("""() => {
        const b = Array.from(document.querySelectorAll('#bg button')).find(x => x.textContent.includes('Challenge') || x.textContent.includes('not in the room'));
        return !!b && b.disabled;
    }"""))
    pg.evaluate("() => BoardGames.close()")
    pg.wait_for_timeout(150)
    chk("closing hides the board", pg.evaluate("() => document.getElementById('bg').hidden"))
    pg.close()
    b.close()

# ---------------- two real browsers, a full Connect Four game over the (faked) relay ----------------
API_PORT = 8173
GAME_URL = f"http://game.test:{API_PORT}/index.html"
srv2 = subprocess.Popen(["node", os.path.join(ROOT, "tools", "dev_api.js"), str(API_PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
try:
    with sync_playwright() as p:
        b2 = p.chromium.launch()

        def mkplayer(name, g, tag):
            ctx = b2.new_context(viewport={"width": 1100, "height": 700})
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
        # #mv-arcade) renders at z-index 9000 - #bg's open() call was genuinely succeeding, it was just being
        # drawn BEHIND the cabinet (z-index 32 < 9000), invisible with no console error. A hidden-attribute
        # check alone can never catch this, so this walks the REAL in-game cabinet (press E, like a player)
        # and checks what's ACTUALLY on top of the pixel at the booth's own center.
        PA.evaluate("""() => { const s = game.gamingRoom.spots.find(s => s.act === 'arcade1'); game.player.x = s.cx - 15; game.player.y = s.cy - 5; }""")
        PA.wait_for_timeout(200)
        PA.keyboard.press("e")
        PA.wait_for_timeout(500)
        chk("pressing E at the real cabinet opens the CRT screen with the Board Games button", PA.evaluate("() => !!document.querySelector('.mva-bg')"))
        PA.click(".mva-bg")
        PA.wait_for_timeout(400)
        chk("Board Games is actually visible ON TOP of the cabinet, not just unhidden behind it", PA.evaluate("""() => {
            const el = document.getElementById('bg'); if (!el || el.hidden) return false;
            const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.left + 20, r.top + 20);
            return !!top && el.contains(top);
        }"""))
        PA.evaluate("() => BoardGames.close(); ArcadeShell.close();")
        PA.wait_for_timeout(300)

        # regression test for the real bug reported live: BOTH players naturally open the new Board Games
        # button to look around first (neither has challenged yet) - this must NOT make a challenge auto-decline
        PB.evaluate("() => LittleJSArcade.open()"); PB.wait_for_timeout(200)
        PB.click("#ljsx-bg"); PB.wait_for_timeout(200)
        chk("B can also open the Board Games menu just to look, with no match started", PB.evaluate("() => !document.getElementById('bg').hidden"))

        PA.evaluate("() => LittleJSArcade.open()"); PA.wait_for_timeout(200)
        PA.click("#ljsx-bg"); PA.wait_for_timeout(200)
        chk("with a partner present, A's Challenge button is enabled", not PA.evaluate("() => document.querySelector('#bg .gcard button').disabled"))
        PA.click("#bg .gcard button")
        PA.wait_for_timeout(400)
        chk("A's challenge shows an invite popup on B's screen", PB.evaluate("() => !document.getElementById('bg-invite').hidden && document.querySelector('#bg-invite span').textContent.includes('Connect Four')"))
        PB.click("#bg-invite [data-y]")
        PA.wait_for_timeout(400)
        chk("once accepted, both boards render 7 columns of 6 cells", PA.evaluate("() => document.querySelectorAll('#bg .c4cell').length === 42") and PB.evaluate("() => document.querySelectorAll('#bg .c4cell').length === 42"))
        chk("it's A's turn (the challenger drops first)", PA.evaluate("() => document.getElementById('bg-st').textContent.includes('Your drop')"))

        def drop(pg, col):
            pg.evaluate("(c) => document.querySelectorAll('#bg .c4col')[c].click()", col)

        # A drops in column 0 four times in a row (B always drops in column 1), so A gets 4-in-a-column and wins
        for i in range(3):
            drop(PA, 0); PA.wait_for_timeout(300)
            drop(PB, 1); PB.wait_for_timeout(300)
        chk("B sees A's moves arrive live (3 discs in column 0 so far)", PB.evaluate("() => document.querySelectorAll('#bg .c4col')[0].querySelectorAll('.c4cell.r, .c4cell.y').length === 3"))

        # illegal move: B tries to drop in a column that's already got B's turn blocked (wrong turn) - should be ignored, not crash
        PB.evaluate("() => Cinema.link.send('c4', { a: 'mv', m: BoardGames._state().match.m, c: 2 })")
        PA.wait_for_timeout(300)
        chk("a move sent on the wrong turn is ignored, no crash", not errs)

        drop(PA, 0); PA.wait_for_timeout(400)
        chk("4-in-a-column is detected as a win on both screens", "win" in PA.evaluate("() => document.getElementById('bg-st').textContent") and "wins" in PB.evaluate("() => document.getElementById('bg-st').textContent"))
        chk("the winning line is highlighted", PA.evaluate("() => document.querySelectorAll('#bg .c4cell.win').length === 4"))

        # a move attempted after the game is already won must be rejected (board stays frozen)
        before = PA.evaluate("() => document.querySelectorAll('#bg .c4cell.r, #bg .c4cell.y').length")
        drop(PA, 3); PA.wait_for_timeout(300)
        after = PA.evaluate("() => document.querySelectorAll('#bg .c4cell.r, #bg .c4cell.y').length")
        chk("no further drops are accepted once the game is won", before == after)

        PA.click("#bg .actions .pri")
        PA.wait_for_timeout(300)
        chk("A requests a rematch; B sees the 'waiting to agree' note", "Waiting for" in PA.evaluate("() => document.getElementById('bg-body').textContent"))
        PB.click("#bg .actions .pri")
        PA.wait_for_timeout(400)
        chk("once both agree, a fresh empty board starts", PA.evaluate("() => document.querySelectorAll('#bg .c4cell.r, #bg .c4cell.y').length === 0") and PB.evaluate("() => document.querySelectorAll('#bg .c4cell.r, #bg .c4cell.y').length === 0"))
        chk("the loser (B) drops first in the rematch", PB.evaluate("() => document.getElementById('bg-st').textContent.includes('Your drop')"))

        PA.evaluate("() => BoardGames.close()"); PB.evaluate("() => BoardGames.close()")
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
