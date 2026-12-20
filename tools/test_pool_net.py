"""Networked 8-ball pool (cinema/pool_net.js): a REAL two-browser match over the real vendored pool engine
(minigames/pool/), proving the deterministic shot-replay design actually works end to end - a shot taken on
one device reproduces the identical physics result on the other, not just "a message was sent".
Run: python3 tools/test_pool_net.py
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

API_PORT = 8174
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

        walk_to(PA, "pool")
        PA.keyboard.press("e")
        chk("A challenging at the pool table sends B an invite", until(PB, "typeof PoolNet!=='undefined' && document.getElementById('pn-invite') && !document.getElementById('pn-invite').hidden"))
        PB.click("#pn-invite [data-y]")

        chk("A's own table opens (the real vendored pool game)", until(PA, "document.getElementById('mv-minigame')!==null", 8000))
        chk("...and so does B's", until(PB, "document.getElementById('mv-minigame')!==null", 8000))
        chk("A is told they're Player 1", until(PA, "(()=>{const e=document.getElementById('pn-seat'); return !!e && e.textContent.includes('Player 1');})()"))
        chk("B is told they're Player 2", until(PB, "(()=>{const e=document.getElementById('pn-seat'); return !!e && e.textContent.includes('Player 2');})()"))

        def iw(pg):
            return pg.evaluate("() => { const f=document.querySelector('#mv-minigame iframe'); return !!(f && f.contentWindow && f.contentWindow.Game && f.contentWindow.Game.gameWorld); }")
        chk("A's real pool engine is up and running (2-player mode, no AI)", until(PA, "(()=>{const f=document.querySelector('#mv-minigame iframe'); const w=f&&f.contentWindow; return !!(w&&w.Game&&w.Game.gameWorld&&w.Game.policy&&!w.AI_ON);})()", 10000))
        chk("...and B's too", until(PB, "(()=>{const f=document.querySelector('#mv-minigame iframe'); const w=f&&f.contentWindow; return !!(w&&w.Game&&w.Game.gameWorld&&w.Game.policy&&!w.AI_ON);})()", 10000))

        def pol(pg, path):
            return pg.evaluate(f"() => {{ const f=document.querySelector('#mv-minigame iframe'); const w=f.contentWindow; return {path}; }}")

        chk("it starts on seat 0's (A's) turn on both tables", pol(PA, "w.Game.policy.turn") == 0 and pol(PB, "w.Game.policy.turn") == 0)
        chk("B's engine correctly refuses to let B shoot - it isn't B's turn", pol(PB, "w.Aim.myTurn()") is False)
        chk("A's engine agrees it's A's turn to shoot", pol(PA, "w.Aim.myTurn()") is True)

        # A (seat 0, Player 1) takes a real, deterministic shot: aim it dead straight down the table, firm power
        PA.evaluate("""() => {
            const f = document.querySelector('#mv-minigame iframe'); const w = f.contentWindow;
            w.Aim.angle = 0; w.Game.gameWorld.stick.setPower(55); w.Aim.shootRequested = true;
        }""")
        PA.wait_for_timeout(300)
        chk("the shot fires locally on A's own table (ball starts moving)", until(PA, "(()=>{const f=document.querySelector('#mv-minigame iframe'); const w=f.contentWindow; return w.Game.gameWorld.whiteBall.moving;})()"))
        chk("...and the SAME shot reproduces on B's table too, from the network relay alone", until(PB, "(()=>{const f=document.querySelector('#mv-minigame iframe'); const w=f.contentWindow; return w.Game.gameWorld.whiteBall.moving;})()", 4000))

        # let the (identical, deterministic) physics settle on both sides - ALL balls, not just the white one,
        # since the engine's own turn-change logic (GameWorld.update) waits for ballsMoving() across the whole
        # table before it runs - then compare the white ball's final rest position
        def settled(pg):
            return pg.evaluate("() => { const f=document.querySelector('#mv-minigame iframe'); const w=f.contentWindow; return !w.Game.gameWorld.ballsMoving(); }")
        okA = False
        for _ in range(60):
            if settled(PA) and settled(PB): okA = True; break
            PA.wait_for_timeout(200)
        chk("the balls stop moving on both sides", okA)
        posA = PA.evaluate("() => { const f=document.querySelector('#mv-minigame iframe'); const b=f.contentWindow.Game.gameWorld.whiteBall; return [Math.round(b.position.x), Math.round(b.position.y)]; }")
        posB = PB.evaluate("() => { const f=document.querySelector('#mv-minigame iframe'); const b=f.contentWindow.Game.gameWorld.whiteBall; return [Math.round(b.position.x), Math.round(b.position.y)]; }")
        chk("the white ball ends up in the EXACT same spot on both tables (deterministic physics, same input)", posA == posB, f"{posA} vs {posB}")

        # turn should now have passed to seat 1 (B) on both sides, in lockstep
        chk("the turn correctly passed to B on both tables", pol(PA, "w.Game.policy.turn") == 1 and pol(PB, "w.Game.policy.turn") == 1)
        chk("now it's B's engine that agrees it can shoot", pol(PB, "w.Aim.myTurn()") is True)
        chk("...and A's that correctly refuses", pol(PA, "w.Aim.myTurn()") is False)

        # a forged shot sent on the WRONG turn must be ignored (A tries to shoot again out of turn)
        before = pol(PB, "[Math.round(w.Game.gameWorld.whiteBall.position.x), Math.round(w.Game.gameWorld.whiteBall.position.y)]")
        PA.evaluate("""() => { Cinema.link.send('pool', { a: 'shot', m: PoolNet.match.m, ang: 1.2, pw: 60 }); }""")
        PA.wait_for_timeout(500)
        after = pol(PB, "[Math.round(w.Game.gameWorld.whiteBall.position.x), Math.round(w.Game.gameWorld.whiteBall.position.y)]")
        chk("a forged out-of-turn shot message changes nothing (the engine's own turn gate, not the network, is what's trusted)", before == after, f"{before} -> {after}")

        # leaving the table tells the other side
        PA.evaluate("() => PoolNet.close()")
        chk("B is told A left the table", PB.wait_for_timeout(600) or until(PB, "document.getElementById('mv-minigame')===null", 3000))

        b.close()
finally:
    srv2.terminate()

chk("no uncaught page errors / console errors", not errs, "\n".join(errs[:10]))
print(sum(res), "/", len(res)); sys.exit(0 if all(res) else 1)
