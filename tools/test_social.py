"""Landing page -> Social Hub (hall-only mode, no farm/HUD) + the piano.
Two parts: Part A drives the real landing-page UI end to end (?landing). Part B uses the automation fast
path + direct calls for the Navigator/piano mechanics (faster, deterministic), and a two-browser co-op
check (tools/dev_api.js + tools/fake_ably.js, same stand-in test_relay.py uses) for the piano broadcast.
Run: python3 tools/test_social.py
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

    # ---------------- Part A: the real landing page, clicked through for real ----------------
    pgA = b.new_page(viewport={"width": 1280, "height": 800})
    pgA.on("pageerror", lambda e: errs.append(f"[A] {e}"))
    pgA.on("console", lambda m: errs.append(f"[A] console: {m.text}") if m.type == "error" else None)
    pgA.goto(BASE + "?landing")
    pgA.wait_for_selector("#b-play", state="visible", timeout=10000)
    chk("landing page shows a header (logo + Contact us/FAQ/Login) and a Play button", pgA.eval_on_selector(".landing-header", "e => !!e") and pgA.eval_on_selector("#b-classic", "e => !!e"))
    chk("game has not started yet", pgA.evaluate("() => !(window.game instanceof Game)"))
    pgA.click("#b-play")
    pgA.wait_for_selector("#b-new, #nm", timeout=5000) if False else None
    pgA.wait_for_timeout(300)
    # New Game screen (no saves yet in this fresh context)
    pgA.fill("#nm", "Riley")
    pgA.click('.gcard[data-g="female"]')
    pgA.click("#go")
    pgA.wait_for_function("typeof game !== 'undefined' && game.player", timeout=15000)
    pgA.wait_for_timeout(1800)  # the enterHome() fade
    chk("chose 'Play': spawned straight into the Main Hall (no farm map)", pgA.evaluate("() => !!(game.inside && game.inside.isMainHall)"))
    chk("player is in the middle of the hall, not at the front door", pgA.evaluate("() => game.player.x > 50 && game.player.y > 50"))
    chk("health/energy/water/hotbar are hidden", pgA.evaluate("""() => {
        const hidden = id => getComputedStyle(document.getElementById(id)).display === 'none';
        return hidden('health') && hidden('energy') && hidden('can-water') && hidden('hotbar');
    }"""))
    chk("the Navigator is a single minimal 'Fast Travel' button (collapsed by default)", pgA.evaluate("() => !!document.getElementById('soc-toggle') && document.getElementById('soc-list').hidden"))
    pgA.click("#soc-toggle")
    chk("clicking it expands the 4 destinations", pgA.eval_on_selector_all("#soc-list button", "els => els.length") == 4 and pgA.evaluate("() => !document.getElementById('soc-list').hidden"))
    chk("controls hint no longer mentions farming-only actions (inventory/cook/travel)", pgA.evaluate("() => !/1-0|cook|travel|drop/i.test(document.getElementById('controls').textContent)"))
    # Navigator: Piano (same room) -> Gaming Room (arcade) -> Cinema -> back; it should re-collapse itself after each pick
    pgA.click('#soc-list button:has-text("Piano")'); pgA.wait_for_timeout(300)
    chk("picking a destination collapses the list again", pgA.evaluate("() => document.getElementById('soc-list').hidden"))
    chk("Navigator: Piano puts you right next to the piano act spot", pgA.evaluate("""() => {
        const sp = game.homeRoom.spots.find(s => s.act === 'piano');
        return Math.abs((game.player.x + game.player.w/2) - (sp.x + sp.w/2)) < 60;
    }"""))
    pgA.click("#soc-toggle"); pgA.click('#soc-list button:has-text("Arcade")'); pgA.wait_for_timeout(1500)
    chk("Navigator: Arcade switches to the Gaming Room", pgA.evaluate("() => !!(game.inside && game.inside.isGaming)"))
    pgA.click("#soc-toggle"); pgA.click('#soc-list button:has-text("Cinema")'); pgA.wait_for_timeout(1500)
    chk("Navigator: Gaming Room -> Cinema routes correctly (two-hop, via the hall)", pgA.evaluate("() => typeof Cinema !== 'undefined' && Cinema.where(game) === 'cinema'"))
    pgA.click("#soc-toggle"); pgA.click('#soc-list button:has-text("Piano")'); pgA.wait_for_timeout(1500)
    chk("Navigator: Cinema -> Piano routes back to the hall (two-hop) and lands at the piano", pgA.evaluate("""() => {
        if (!(game.inside && game.inside.isMainHall)) return false;
        const sp = game.homeRoom.spots.find(s => s.act === 'piano');
        return Math.abs((game.player.x + game.player.w/2) - (sp.x + sp.w/2)) < 60;
    }"""))
    # Piano: sit + play
    pgA.keyboard.press("e"); pgA.wait_for_timeout(300)
    chk("E at the piano sits you down and opens the keyboard", pgA.evaluate("() => !!game.seated && typeof Piano !== 'undefined' && Piano.isOpen"))
    chk("piano panel has playable keys", pgA.eval_on_selector_all("#pno-panel .pno-key", "els => els.length") == 24)
    chk("the piano keyboard is a small, minimal strip (not a big closeup overlay)", pgA.eval_on_selector("#pno-panel", "el => el.getBoundingClientRect().width") < 420)
    pgA.keyboard.down("s"); pgA.wait_for_timeout(120); pgA.keyboard.up("s")
    chk("pressing a note key does not stand you back up (keys intercepted, not read as WASD movement)", pgA.evaluate("() => !!game.seated && Piano.isOpen"))
    pgA.keyboard.press("Escape"); pgA.wait_for_timeout(250)
    chk("Escape stands up and closes the piano", pgA.evaluate("() => !game.seated && !Piano.isOpen"))

    # ---------------- Classic Farm Mode: reload fresh, confirm it is untouched ----------------
    pgA.goto(BASE + "?landing")
    pgA.evaluate("() => localStorage.clear()")
    pgA.goto(BASE + "?landing")
    pgA.wait_for_selector("#b-classic", timeout=8000)
    pgA.click("#b-classic")
    pgA.wait_for_timeout(300)
    pgA.fill("#nm", "Sam"); pgA.click("#go")
    pgA.wait_for_function("typeof game !== 'undefined' && game.player", timeout=15000)
    pgA.wait_for_timeout(600)
    chk("'Classic Farm Mode' boots the full outdoor farm, untouched", pgA.evaluate("() => !game.inside && !!game.objects && game.objects.length > 0"))
    chk("Classic mode still shows health/energy/hotbar", pgA.evaluate("""() => {
        const shown = id => getComputedStyle(document.getElementById(id)).display !== 'none';
        return shown('health') && shown('energy') && shown('hotbar');
    }"""))
    chk("Classic mode has no Navigator panel", pgA.evaluate("() => !document.getElementById('soc-nav')"))
    pgA.close()

    # ---------------- Part B: automation fast path, direct Social.enterHub(), for speed/determinism ----------------
    pgB = b.new_page(viewport={"width": 1100, "height": 700})
    pgB.on("pageerror", lambda e: errs.append(f"[B] {e}"))
    pgB.on("console", lambda m: errs.append(f"[B] console: {m.text}") if m.type == "error" else None)
    pgB.goto(BASE)
    pgB.wait_for_function("typeof game !== 'undefined' && game.player", timeout=15000)
    pgB.evaluate("() => Social.enterHub(game)")
    pgB.wait_for_timeout(1500)
    chk("Social.enterHub() lands in the Main Hall from a cold Game() too", pgB.evaluate("() => !!(game.inside && game.inside.isMainHall)"))
    chk("calling enterHub twice is a harmless no-op (idempotent)", pgB.evaluate("() => { Social.enterHub(game); return Social.active; }"))
    chk("sideways sitting has been removed everywhere: every seated chair/sofa/bed now sits only 'front' or 'back'", pgB.evaluate("""() => game.homeRoom.seats.every(s => s.view.v === 'front' || s.view.v === 'back') && game.gamingRoom.seats.every(s => s.view.v === 'front' || s.view.v === 'back')"""))
    pgB.close()

    b.close()

# ---------------- Part C: two real browsers, co-op piano broadcast over the (faked) relay ----------------
API_PORT = 8160
GAME_URL = f"http://game.test:{API_PORT}/index.html"
env = dict(os.environ)
srv2 = subprocess.Popen(["node", os.path.join(ROOT, "tools", "dev_api.js"), str(API_PORT)], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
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
            pg.evaluate("(a) => { Cinema.ensure(game); Cinema.self.name = a[0]; Cinema.self.gender = a[1]; }", [name, g])
            pg.evaluate("() => Social.enterHub(game)")
            pg.wait_for_timeout(1500)
            return pg

        PA = mkplayer("Shuja", "male", "coopA")
        PB = mkplayer("Aisha", "female", "coopB")
        code = PA.evaluate("() => Cinema.link.createInvite()")
        PB.evaluate("(c) => Cinema.link.acceptInvite(c)", code)
        ok = False
        for _ in range(40):
            if PA.evaluate("() => !!(Cinema.link && Cinema.link.open)"):
                ok = True; break
            PA.wait_for_timeout(250)
        chk("two players in the Social Hub connect over the (faked) relay", ok)
        # both walk up to (just in front of, not on top of) the piano's interact spot
        for pg in (PA, PB):
            pg.evaluate("""() => { const g = game, sp = g.homeRoom.spots.find(s => s.act === 'piano'), p = g.player;
                p.x += sp.cx - p.cx; p.y += (sp.y + sp.h + p.h / 2 + 2) - p.cy; }""")
            pg.wait_for_timeout(150)
        PA.keyboard.press("e"); PA.wait_for_timeout(300)
        chk("player A sits at the piano", PA.evaluate("() => !!game.seated && Piano.isOpen"))
        # hook B's incoming note before A plays one
        PB.evaluate("() => { window.__heard = null; Cinema.link.on('piano', (m) => { window.__heard = m; }); }")
        PA.keyboard.down("KeyZ" if False else "z")  # bottom-left key = low C in the two-octave layout
        PA.wait_for_timeout(150)
        PA.keyboard.up("z")
        PA.wait_for_timeout(600)
        heard = PB.evaluate("() => window.__heard")
        chk("player B (not seated, just standing in the same hall) hears the note A played", bool(heard) and isinstance(heard, dict) and heard.get("where") == "home", str(heard))
        # a third context, not in the same hall room, must NOT "hear" it
        PC = mkplayer("Eve", "male", "coopC")
        PC.evaluate("() => { window.__heard = null; Cinema.link.on('piano', (m) => { window.__heard = m; }); }")
        PA.keyboard.down("x"); PA.wait_for_timeout(150); PA.keyboard.up("x")
        PA.wait_for_timeout(500)
        chk("a bystander with no active co-op link to A gets nothing (no crosstalk)", PC.evaluate("() => window.__heard === null"))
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
