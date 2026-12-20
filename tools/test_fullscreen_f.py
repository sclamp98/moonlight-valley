"""Covers this round's cinema fullscreen cleanup, on top of the existing auto-hide coverage in
test_chat_redesign.py:
  - while fullscreen, the paste-a-link / Load Video row (.cin-row) is hidden - changing the video is something
    you do from the normal view, not a stray control floating over the picture.
  - "F" toggles fullscreen while watching (sitting, or the panel open), the same way "C"/"I" are gated, and
    does NOT reach game.js's own "F" (use the hoe) anywhere else.
Single-player is enough here - this is UI-only, not a co-op/data-channel behavior.
Run: python tools/test_fullscreen_f.py        (MAPSHOTS=<dir> to choose where screenshots go)"""
import subprocess, time, sys, os  # noqa: F401 (time used below for polling)
from playwright.sync_api import sync_playwright

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = "8144"
URL = f"http://localhost:{PORT}/index.html"
FAKE = os.path.join(root, "tools", "cinema_fake_yt.js")
out = os.environ.get("MAPSHOTS", "/tmp")
res, errs = [], []


def chk(name, ok, extra=""):
    res.append(bool(ok)); print(("PASS " if ok else "FAIL ") + name, extra if not ok else "")


srv = subprocess.Popen([sys.executable, "-m", "http.server", PORT], cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
try:
    with sync_playwright() as pw:
        br = pw.chromium.launch()
        ctx = br.new_context(viewport={"width": 1280, "height": 720})
        pg = ctx.new_page()
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.on("console", lambda m: errs.append(f"console: {m.text}") if m.type == "error" and "favicon" not in m.text else None)
        pg.add_init_script(path=FAKE)
        pg.goto(URL); pg.wait_for_timeout(1200)

        def ev(js, arg=None): return pg.evaluate(js, arg) if arg is not None else pg.evaluate(js)
        def wait(ms): pg.wait_for_timeout(ms)
        def key(k): pg.keyboard.press(k); wait(150)

        ev("game.enterHome()"); wait(800); ev("game.enterCinema()"); wait(800)
        chk("in the cinema", ev("!!(game.inside && game.inside.isCinema)"))
        ev("Cinema.ensure(game)")
        ev("""()=>{ const s=game.inside.spots.find(s=>s.act==='sit' && s.slot===0), p=game.player; p.x += s.cx - p.cx; p.y += s.cy - p.cy; }""")
        wait(150)
        key("e")
        chk("sitting down (watching)", ev("!!game.sitting"))

        # ---------- "F" toggles fullscreen while watching ----------
        chk("not fullscreen yet", not ev("Cinema.ui._fsOn"))
        key("f")
        chk("F enters fullscreen while watching", ev("Cinema.ui._fsOn") is True)
        chk("...and the paste-link row is hidden while fullscreen", ev(
            "getComputedStyle(document.querySelector('.cin-row')).display") == "none")
        key("f")
        chk("F exits fullscreen again", not ev("Cinema.ui._fsOn"))
        chk("...and the paste-link row is back", ev(
            "getComputedStyle(document.querySelector('.cin-row')).display") != "none")

        # ---------- "F" must never reach game.js's own hoe hotkey, and must do nothing away from the TV ----------
        # leaving all the way out to the farm (not just standing up, and not just upstairs in the house -
        # both are still "this.inside", which runs its own update path with no hoe hotkey at all)
        ev("game.leaveCinema()")
        end = time.time() + 3
        while time.time() < end and ev("!!(game.inside && game.inside.isMainHall)") is not True:
            wait(80)
        end = time.time() + 3
        while time.time() < end and ev("!!game.fade"):            # leaveHome() no-ops while a fade is still mid-flight
            wait(80)
        ev("game.leaveHome()")
        end = time.time() + 3
        while time.time() < end and ev("!!game.inside"):
            wait(80)
        chk("actually out on the farm now", not ev("!!game.inside"))
        before_fs = ev("Cinema.ui._fsOn")
        hoeUsed = ev("""()=>{ window.__hoe=false; const o=game.useSelected.bind(game);
          game.useSelected=(k)=>{ if(k==='hoe') window.__hoe=true; return o(k); }; return true; }""")
        key("f")
        chk("away from the TV, F still reaches the farm's own hoe-use hotkey, untouched", ev("window.__hoe") is True)
        chk("...and does NOT also toggle cinema fullscreen", ev("Cinema.ui._fsOn") == before_fs)

        br.close()
finally:
    srv.terminate()

chk("no uncaught page errors / console errors", not errs, "\n".join(errs[:8]))
print(sum(res), "/", len(res)); sys.exit(0 if all(res) else 1)
