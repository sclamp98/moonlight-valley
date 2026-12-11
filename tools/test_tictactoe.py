"""Tic-Tac-Toe: the 4th arcade mini-game (cinema/tictactoe.js), solo vs the computer and head-to-head
with a co-op partner over the (faked) relay (tools/dev_api.js + tools/fake_ably.js, same stand-in
tools/test_relay.py uses).
Run: python3 tools/test_tictactoe.py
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

    # ---------------- Part A: solo vs the computer, on a single page ----------------
    pg = b.new_page(viewport={"width": 1100, "height": 700})
    pg.on("pageerror", lambda e: errs.append(f"[solo] {e}"))
    pg.on("console", lambda m: errs.append(f"[solo] console: {m.text}") if m.type == "error" else None)
    pg.goto(BASE)
    pg.wait_for_function("typeof game !== 'undefined' && game.player", timeout=15000)
    pg.evaluate("() => { Cinema.ensure(game); Arcade.open(game); }")
    pg.wait_for_timeout(300)
    chk("the Arcade menu has a 4th game card for Tic-Tac-Toe", pg.evaluate("""() => Array.from(document.querySelectorAll('#arc .gcard h3')).some(h => h.textContent === 'Tic-Tac-Toe')"""))
    pg.evaluate("() => TicTacToe.startSolo()")
    pg.wait_for_timeout(200)
    chk("starting solo opens the board with 9 empty cells, X to move first", pg.evaluate("""() => document.querySelectorAll('#ttt .cell').length === 9 && document.getElementById('ttt-st').textContent.includes('Your move')"""))
    # play the top-left corner, then keep playing reasonable moves until the game ends (computer isn't perfect, but never crashes)
    for _ in range(9):
        done = pg.evaluate("() => document.getElementById('ttt-act').children.length > 0")
        if done: break
        pg.evaluate("""() => { const cells = Array.from(document.querySelectorAll('#ttt .cell')); const i = cells.findIndex(c => !c.disabled); if (i >= 0) cells[i].click(); }""")
        pg.wait_for_timeout(700)
    chk("a solo game reaches an end (win/lose/draw) without errors, and offers Play Again", pg.evaluate("""() => { const st = document.getElementById('ttt-st').textContent; return /win|lose|draw/i.test(st) && !!document.querySelector('#ttt-act .pri'); }"""))
    pg.click("#ttt-act .pri")
    pg.wait_for_timeout(200)
    chk("Play Again (solo) starts a fresh empty board", pg.evaluate("() => document.querySelectorAll('#ttt .cell:not(:empty)').length === 0"))
    pg.evaluate("() => TicTacToe.close()")
    pg.wait_for_timeout(150)
    chk("closing it hides the board", pg.evaluate("() => document.getElementById('ttt').hidden"))
    pg.close()

    b.close()

# ---------------- Part B: two real browsers, head-to-head over the (faked) relay ----------------
API_PORT = 8161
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
        chk("both players connect over the (faked) relay, both in the Gaming Room", okc and PA.evaluate("() => Cinema.where(game) === 'gaming'") and PB.evaluate("() => Cinema.where(game) === 'gaming'"))

        herec = False  # wait for A to actually see (via the synced "pos" messages) that B is in the Gaming Room, not just that the link is open
        for _ in range(40):
            if PA.evaluate("() => !!(Cinema.remote && Cinema.remote.where === 'gaming')"):
                herec = True; break
            PA.wait_for_timeout(250)
        chk("A's screen sees B is in the Gaming Room (position sync)", herec)

        PA.evaluate("() => { Arcade.open(game); TicTacToe.challenge(); }")
        PA.wait_for_timeout(500)
        chk("A's challenge shows an invite popup on B's screen", PB.evaluate("() => !document.getElementById('ttt-invite').hidden"))
        PB.click("#ttt-invite [data-y]")
        PA.wait_for_timeout(400)
        chk("A's board unlocks once B accepts", PA.evaluate("() => document.getElementById('ttt-st').textContent.includes('Your move')"))
        chk("B's board shows it's A's turn (A went first, as the challenger)", PB.evaluate("() => document.getElementById('ttt-st').textContent.includes('Waiting')"))

        # A (X) plays the center; B should see it appear live
        PA.evaluate("() => document.querySelectorAll('#ttt .cell')[4].click()")
        PA.wait_for_timeout(400)
        chk("B sees A's move arrive live", PB.evaluate("() => document.querySelectorAll('#ttt .cell')[4].textContent === 'X'"))
        chk("it is now B's turn on both screens", PA.evaluate("() => document.getElementById('ttt-st').textContent.includes('Waiting')") and PB.evaluate("() => document.getElementById('ttt-st').textContent.includes('Your move')"))

        # B tries to play a cell that's already taken (hostile/buggy client simulation) - must be ignored, not crash, not flip the turn
        PB.evaluate("() => { /* direct illegal send bypassing the disabled button, as a hostile client would */ Cinema.link.send('ttt', {t:'mv', m: document.getElementById('ttt-sub') ? undefined : undefined}); }")
        bad = PA.evaluate("() => true")  # just confirm no crash happened from the malformed send above
        chk("a malformed move message doesn't crash the game", bad and not errs)

        # B (O) plays top-left; let the match run to completion by having A try to win straightforwardly: A plays 0,1 forcing a block, etc.
        # Simpler: just alternate clicking the first enabled cell on whichever side's turn it is until the match ends, proving full-game sync.
        for _ in range(9):
            a_turn = PA.evaluate("() => Array.from(document.querySelectorAll('#ttt .cell')).some(c => !c.disabled)")
            b_turn = PB.evaluate("() => Array.from(document.querySelectorAll('#ttt .cell')).some(c => !c.disabled)")
            a_done = PA.evaluate("() => document.getElementById('ttt-act').children.length > 0")
            if a_done: break
            if a_turn:
                PA.evaluate("() => { const cells = Array.from(document.querySelectorAll('#ttt .cell')); const i = cells.findIndex(c => !c.disabled); if (i >= 0) cells[i].click(); }")
            elif b_turn:
                PB.evaluate("() => { const cells = Array.from(document.querySelectorAll('#ttt .cell')); const i = cells.findIndex(c => !c.disabled); if (i >= 0) cells[i].click(); }")
            PA.wait_for_timeout(350); PB.wait_for_timeout(350)
        aboard = PA.evaluate("() => Array.from(document.querySelectorAll('#ttt .cell')).map(c => c.textContent)")
        bboard = PB.evaluate("() => Array.from(document.querySelectorAll('#ttt .cell')).map(c => c.textContent)")
        chk("both boards agree on the final position (no desync between the two players)", aboard == bboard, f"A={aboard} B={bboard}")
        chk("the match reached an end state on both sides", PA.evaluate("() => document.getElementById('ttt-act').children.length > 0") and PB.evaluate("() => document.getElementById('ttt-act').children.length > 0"))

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
