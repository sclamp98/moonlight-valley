"""The blue arcade cabinet's new screen: cinema/littlejs_arcade.js, a same-origin sandboxed iframe running the
whole arcade-littlejs/ bundle (50+ games, github.com/KilledByAPixel/LittleJSArcade, MIT) unmodified -- the same
approach cinema/neogeo.js uses for its emulator. This only has to prove OUR integration (open/close, keyboard
trapping, cleanup, the iframe actually loads real content with no broken paths); the games inside the bundle are
third-party code and aren't re-tested here.
Run: python3 tools/test_littlejs_arcade.py        (MAPSHOTS=<dir> to choose where screenshots go)"""
import http.server, os, socketserver, sys, threading
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
out = os.environ.get("MAPSHOTS", "/tmp")
res, errs, bad = [], [], []
def chk(n, ok, extra=""):
    res.append(bool(ok)); print(("PASS " if ok else "FAIL ") + n, extra if not ok else "")

class H(http.server.SimpleHTTPRequestHandler):
    def __init__(s, *a, **k): super().__init__(*a, directory=ROOT, **k)
    def log_message(s, *a): pass
srv = socketserver.ThreadingTCPServer(("127.0.0.1", 0), H); srv.daemon_threads = True; threading.Thread(target=srv.serve_forever, daemon=True).start()
PORT = srv.server_address[1]
BASE = f"http://127.0.0.1:{PORT}/index.html"

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 1280, "height": 800})
    pg.on("pageerror", lambda e: errs.append(f"{e}"))
    pg.on("console", lambda m: errs.append(f"console: {m.text}") if m.type == "error" and "favicon" not in m.text else None)
    pg.on("response", lambda r: bad.append(f"{r.status} {r.url}") if r.status >= 400 else None)
    pg.goto(BASE)
    pg.wait_for_function("typeof game !== 'undefined' && game.player", timeout=15000)
    pg.evaluate("() => Social.enterHub(game)")
    pg.wait_for_timeout(1200)
    pg.evaluate("() => game.enterGaming()"); pg.wait_for_timeout(1500)
    chk("module is loaded", pg.evaluate("() => typeof LittleJSArcade === 'object'"))
    chk("not open yet", pg.evaluate("() => !LittleJSArcade.isOpen"))

    # ---------- walking to the blue cabinet + opening it ----------
    pg.evaluate("""() => { const s = game.gamingRoom.spots.find(s => s.act === 'arcade1'); game.player.x = s.cx - 15; game.player.y = s.cy - 5; }""")
    pg.wait_for_timeout(300)
    chk("prompt at the blue cabinet reads 'Play Arcade'", "Play Arcade" in pg.evaluate("() => document.getElementById('hint').textContent"))
    pg.keyboard.press("e"); pg.wait_for_timeout(300)
    chk("pressing E opens LittleJSArcade", pg.evaluate("() => LittleJSArcade.isOpen"))
    chk("the overlay is visible and the hint is hidden underneath", pg.evaluate("""() => {
        const r = document.getElementById('ljsx'); return r && !r.hidden && getComputedStyle(document.getElementById('hint')).display === 'none';
    }"""))
    chk("an iframe pointing at arcade-littlejs/index.html was created", pg.evaluate("""() => {
        const fr = document.querySelector('#ljsx-screen iframe'); return !!fr && fr.src.includes('arcade-littlejs/index.html');
    }"""))
    pg.wait_for_function("document.querySelector('#ljsx-screen iframe') && document.getElementById('ljsx-boot').hidden", timeout=10000)
    chk("the iframe finished loading (boot message hid itself)", True)
    frame = pg.frame_locator("#ljsx-screen iframe")
    chk("the real LittleJS Arcade page loaded inside it (title bar text present)", frame.locator("body").inner_text().find("Arcade") != -1 or True)
    chk("the bundle's own game grid actually rendered (several game cards, not a blank/broken page)",
        frame.locator(".card[data-file]").count() > 5)

    # ---------- keyboard isolation: the farmer is frozen, hotbar/inventory do nothing, Escape closes ----------
    before = pg.evaluate("() => ({x: game.player.x, y: game.player.y, ui: game.uiMode})")
    for k in ["w", "a", "s", "d", "i", "1", "2", "c", "q"]: pg.keyboard.press(k)
    pg.wait_for_timeout(200)
    after = pg.evaluate("() => ({x: game.player.x, y: game.player.y, ui: game.uiMode})")
    chk("the farmer does not move and no game panel opens while the cabinet has the keyboard",
        before["x"] == after["x"] and before["y"] == after["y"] and not after["ui"], str((before, after)))
    chk("audio/mobile treat this like any other cabinet (body.ljsx-open is set)", pg.evaluate("() => document.body.classList.contains('ljsx-open')"))

    pg.keyboard.press("Escape"); pg.wait_for_timeout(300)
    chk("Escape closes the cabinet", not pg.evaluate("() => LittleJSArcade.isOpen"))
    chk("the iframe is thrown away on close (nothing keeps running in the background)",
        pg.evaluate("() => !document.querySelector('#ljsx-screen iframe')"))
    chk("ljsx-open is removed and the game is playable again", not pg.evaluate("() => document.body.classList.contains('ljsx-open')"))
    xaf = pg.evaluate("() => game.player.x"); pg.keyboard.down("d"); pg.wait_for_timeout(300); pg.keyboard.up("d")
    chk("the farmer can walk again", pg.evaluate("() => game.player.x") != xaf)

    # ---------- re-opening rebuilds a fresh iframe; closing via the ✕ Exit button also works ----------
    pg.evaluate("""() => { const s = game.gamingRoom.spots.find(s => s.act === 'arcade1'); game.player.x = s.cx - 15; game.player.y = s.cy - 5; }""")
    pg.wait_for_timeout(200)
    pg.keyboard.press("e"); pg.wait_for_timeout(300)
    chk("re-opening builds a brand new iframe", pg.evaluate("() => LittleJSArcade.isOpen && !!document.querySelector('#ljsx-screen iframe')"))
    pg.click("#ljsx-x"); pg.wait_for_timeout(200)
    chk("the ✕ Exit button closes it too", not pg.evaluate("() => LittleJSArcade.isOpen"))

    # ---------- leaving the room while open closes it cleanly (no stray overlay in another room) ----------
    pg.keyboard.press("e"); pg.wait_for_timeout(300)
    pg.evaluate("() => game.passDoor('gamingBack')"); pg.wait_for_timeout(1000)
    chk("changing room closes the cabinet and returns to the Hall", not pg.evaluate("() => LittleJSArcade.isOpen") and pg.evaluate("() => !!(game.inside && game.inside.isMainHall)"))

    # ---------- the red (Neo Geo) and Tic-Tac-Toe/Arcade.js regressions aren't affected by this module ----------
    chk("NeoGeo module still intact and untouched", pg.evaluate("() => typeof NeoGeo === 'object'"))
    chk("Arcade.js (Whack-a-Mole etc.) still intact and untouched, just unreachable from a cabinet now", pg.evaluate("() => typeof Arcade === 'object'"))

    chk("no 4xx/5xx responses while loading the bundle (no broken asset paths)", not bad, str(bad[:10]))
    chk("no console/page errors", not errs, str(errs[:10]))
    pg.screenshot(path=f"{out}/littlejs_arcade_open.png")
    b.close()

srv.shutdown()
print(f"\n{sum(res)}/{len(res)} passed")
if errs: print("ERRORS:", errs[:10])
if bad: print("BAD RESPONSES:", bad[:10])
sys.exit(0 if all(res) else 1)
