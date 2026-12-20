"""Networked foosball (cinema/foosball_net.js): a REAL two-browser match over the real vendored foosball
engine (minigames/foosball/) - host-authoritative streaming, since foosball is simultaneous (not turn-based
like pool), so two independently-ticking real-time loops would drift. Proves: the host runs the one real
simulation with no AI, the guest never runs its own physics (render-only), the guest's own key presses move
the HOST's simulated team-1 figures, the host's game-state snapshots visibly update the guest's own copy
(including a scored goal updating the score on both sides), and leaving the table tells the other side.
Run: python3 tools/test_foosball_net.py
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

API_PORT = 8175
GAME_URL = f"http://game.test:{API_PORT}/index.html"
srv2 = subprocess.Popen(["node", os.path.join(ROOT, "tools", "dev_api.js"), str(API_PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
try:
    with sync_playwright() as p:
        b = p.chromium.launch()

        def mkplayer(name, g, tag):
            ctx = b.new_context(viewport={"width": 1200, "height": 800})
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

        def ev(pg, js, arg=None): return pg.evaluate(js, arg) if arg is not None else pg.evaluate(js)
        def until(pg, js, timeout=15000, step=150):
            end = time.time() + timeout / 1000
            while time.time() < end:
                try:
                    if ev(pg, js): return True
                except Exception: pass
                pg.wait_for_timeout(step)
            return False

        PA = mkplayer("Shuja", "male", "A")
        PB = mkplayer("Aisha", "female", "B")
        code = PA.evaluate("() => Cinema.link.createInvite()")
        PB.evaluate("(c) => Cinema.link.acceptInvite(c)", code)
        chk("both players connect over the (faked) relay", until(PA, "!!(Cinema.link && Cinema.link.open)"))
        chk("A sees B is in the Gaming Room", until(PA, "!!(Cinema.remote && Cinema.remote.where === 'gaming')"))

        def walk_to(pg, act):
            ev(pg, "(a) => { const s = game.gamingRoom.spots.find(s => s.act === a); game.player.x = s.cx - 15; game.player.y = s.cy - 5; }", act)
            pg.wait_for_timeout(150)

        walk_to(PA, "foosball")
        PA.keyboard.press("e")
        chk("A challenging at the foosball table sends B an invite", until(PB, "typeof FoosballNet!=='undefined' && document.getElementById('fn-invite') && !document.getElementById('fn-invite').hidden"))
        PB.click("#fn-invite [data-y]")

        chk("A's own table opens (the real vendored foosball game)", until(PA, "document.getElementById('mv-minigame')!==null", 8000))
        chk("...and so does B's", until(PB, "document.getElementById('mv-minigame')!==null", 8000))
        chk("A is told they're Player 1 (left)", until(PA, "(()=>{const e=document.getElementById('fn-seat'); return !!e && e.textContent.includes('Player 1');})()"))
        chk("B is told they're Player 2 (right)", until(PB, "(()=>{const e=document.getElementById('fn-seat'); return !!e && e.textContent.includes('Player 2');})()"))

        def fb(pg, path, timeout=10000):
            def f(): return pg.evaluate(f"() => {{ const fr=document.querySelector('#mv-minigame iframe'); const w=fr&&fr.contentWindow; return w && w.Foosball ? {path} : null; }}")
            return f, until(pg, f"(()=>{{const fr=document.querySelector('#mv-minigame iframe'); const w=fr&&fr.contentWindow; return !!(w&&w.Foosball&&w.Foosball.game);}})()", timeout)

        # mode 1 is the engine's own "2 players" mode - team 1 is marked human (a real guest, not the AI),
        # exactly like local 2-player hotseat already works; the AI opponent never runs in a networked match
        chk("A (the host) is running the real simulation (2-player mode, team 1 is a real guest not the AI)", until(PA, "(()=>{const fr=document.querySelector('#mv-minigame iframe'); const w=fr.contentWindow; return !!(w.Foosball&&w.Foosball.game&&w.Foosball.game.mode===1&&w.Foosball.game.teams[1].human&&!w.__mvFoosballRenderOnly);})()", 10000))
        chk("B (the guest) never runs its own physics - render-only", until(PB, "(()=>{const fr=document.querySelector('#mv-minigame iframe'); const w=fr.contentWindow; return w.__mvFoosballRenderOnly===true;})()", 10000))
        chk("B's copy of the game state arrives from the network (not nothing)", until(PB, "(()=>{const fr=document.querySelector('#mv-minigame iframe'); const w=fr.contentWindow; return !!(w.Foosball&&w.Foosball.game&&w.Foosball.state==='play');})()", 10000))

        def iwget(pg, path):
            return pg.evaluate(f"() => {{ const fr=document.querySelector('#mv-minigame iframe'); const w=fr.contentWindow; return {path}; }}")

        # B (guest, team 1 / right side) presses their own real keys - arrow-up - which should move the
        # HOST's own simulated team-1 figures (A's table), proving the guest's input really reaches the sim.
        oy_before = iwget(PA, "w.Foosball.game.teams[1].oy")
        PB.evaluate("() => { const fr=document.querySelector('#mv-minigame iframe'); const w=fr.contentWindow; w.Foosball.keys.arrowup = true; }")
        PB.wait_for_timeout(900)  # a guestTick (180ms) plus a hostTick (~55ms) plus real sim movement time
        oy_after = iwget(PA, "w.Foosball.game.teams[1].oy")
        chk("B's own key press moved team 1's figures on A's (host's) real simulation", oy_after != oy_before, f"{oy_before} -> {oy_after}")
        PB.evaluate("() => { const fr=document.querySelector('#mv-minigame iframe'); const w=fr.contentWindow; w.Foosball.keys.arrowup = false; }")
        PB.wait_for_timeout(300)

        # that same host-side movement should show up on B's own (render-only) rendered copy via the
        # state-stream, proving snapshots actually flow host -> guest and aren't just a no-op
        PA.wait_for_timeout(400)
        oy_on_b = iwget(PB, "w.Foosball.game.teams[1].oy")
        chk("...and B's own screen reflects that same movement, from the host's state stream alone", abs(oy_on_b - oy_after) < 1, f"host={oy_after} guest={oy_on_b}")

        # force an actual goal on the host's real simulation and confirm the score syncs to the guest too
        PA.evaluate("""() => {
            const fr = document.querySelector('#mv-minigame iframe'); const w = fr.contentWindow;
            const g = w.Foosball.game;
            g.ball.x = w.Foosball.consts.FX + w.Foosball.consts.FW - 2; g.ball.y = w.Foosball.consts.CY;
            g.ball.vx = 260; g.ball.vy = 0;
        }""")
        scoredA = False
        for _ in range(40):
            s = iwget(PA, "w.Foosball.game.score[0]")
            if s and s > 0: scoredA = True; break
            PA.wait_for_timeout(200)
        chk("a goal is actually scored on the host's real simulation", scoredA)
        okSync = False
        for _ in range(20):
            if iwget(PB, "w.Foosball.game.score[0]") == iwget(PA, "w.Foosball.game.score[0]"): okSync = True; break
            PB.wait_for_timeout(250)
        chk("...and the score syncs to the guest's screen too, from the state stream", okSync)

        # leaving the table tells the other side
        PA.evaluate("() => FoosballNet.close()")
        chk("B is told A left the table", PB.wait_for_timeout(600) or until(PB, "document.getElementById('mv-minigame')===null", 3000))

        b.close()
finally:
    srv2.terminate()

chk("no uncaught page errors / console errors", not errs, "\n".join(errs[:10]))
print(sum(res), "/", len(res)); sys.exit(0 if all(res) else 1)
