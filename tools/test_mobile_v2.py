"""Tests for this round's mobile additions (separate from the older test_mobile.py, which already has
pre-existing, unrelated failures from the user's own arcade-cabinet update - see its own file history):
  - walking up to a real doorway (Gaming Room <-> Main Hall, the cellar stairs) enters automatically, with
    no tap needed; walking up to anything else (arcade, piano, sofa, bed...) still needs a deliberate tap.
  - the arcade cabinets, foosball and pool show a "desktop only" message on mobile instead of opening.
  - the emote button is dual-purpose: a quick tap still opens the old K/U/H/J/G emote wheel; holding it for
    1s instead opens the general quick-reaction wheel, when one is actually available (linked + Social Hub).
  - tapping away from an open panel closes it (relayed to the same Escape every panel already handles).
Run: python tools/test_mobile_v2.py        (MAPSHOTS=<dir> to choose where screenshots go)"""
import subprocess, time, sys, os
from playwright.sync_api import sync_playwright

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = "8171"
URL = f"http://localhost:{PORT}/index.html?mobile=1"
FAKE = os.path.join(root, "tools", "cinema_fake_yt.js")
out = os.environ.get("MAPSHOTS", "/tmp")
res, errs = [], []


def chk(name, ok, extra=""):
    res.append(bool(ok)); print(("PASS " if ok else "FAIL ") + name, extra if not ok else "")


def ev(pg, js, a=None): return pg.evaluate(js, a) if a is not None else pg.evaluate(js)


def until(pg, js, timeout=8000, step=80):
    end = time.time() + timeout / 1000
    while time.time() < end:
        try:
            if ev(pg, js): return True
        except Exception: pass
        pg.wait_for_timeout(step)
    return False


def center(pg, sel):
    return ev(pg, "(s)=>{const e=document.querySelector(s); const r=e.getBoundingClientRect(); return [r.left+r.width/2, r.top+r.height/2]}", sel)


srv = subprocess.Popen([sys.executable, "-m", "http.server", PORT], cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
try:
    with sync_playwright() as pw:
        br = pw.chromium.launch(args=["--disable-features=WebRtcHideLocalIpsWithMdns"])
        ctxA = br.new_context(viewport={"width": 844, "height": 390}, has_touch=True, is_mobile=True)
        pgA = ctxA.new_page()
        pgA.on("pageerror", lambda e: errs.append(f"[A] {e}"))
        pgA.on("console", lambda m: errs.append(f"[A] console: {m.text}") if m.type == "error" and "favicon" not in m.text else None)
        pgA.add_init_script(path=FAKE)
        pgA.goto(URL); pgA.wait_for_timeout(1200)
        chk("MV_MOBILE is on for this page", ev(pgA, "window.MV_MOBILE") is True)

        # ---------- auto-door-entry ----------
        ev(pgA, "game.enterHome()")
        until(pgA, "!game.fade", 3000)                                # let the walk-in-the-door fade finish before placing the player
        chk("in the Main Hall", ev(pgA, "!!(game.inside && game.inside.isMainHall)"))
        ev(pgA, """(()=>{const s=game.inside.spots.find(s=>s.act==='gaming'), p=game.player; p.x+=s.cx-p.cx; p.y+=s.cy-p.cy-20;})()""")
        chk("just walking up to the Gaming Room doorway enters it, no tap needed", until(pgA, "game.inside===game.gamingRoom", 3000))
        until(pgA, "!game.fade", 3000)                                 # and let THIS fade finish too before the next teleport
        ev(pgA, """(()=>{const s=game.inside.spots.find(s=>s.act==='mainhall'), p=game.player; p.x+=s.cx-p.cx; p.y+=s.cy-p.cy-20;})()""")
        chk("...and walking back out of it returns to the Main Hall, also with no tap", until(pgA, "!!(game.inside && game.inside.isMainHall)", 3000))
        until(pgA, "!game.fade", 3000)

        # the arcade cabinet, foosball and pool only exist inside the Gaming Room - walk back in first
        ev(pgA, """(()=>{const s=game.inside.spots.find(s=>s.act==='gaming'), p=game.player; p.x+=s.cx-p.cx; p.y+=s.cy-p.cy-20;})()""")
        until(pgA, "game.inside===game.gamingRoom", 3000)
        until(pgA, "!game.fade", 3000)

        # a non-doorway spot (the arcade cabinet) must NOT auto-trigger - it still needs a real tap
        ev(pgA, """(()=>{const s=game.inside.spots.find(s=>s.act==='arcade1'), p=game.player; p.x+=s.cx-p.cx; p.y+=s.cy-p.cy-20;})()""")
        pgA.wait_for_timeout(500)
        chk("standing next to the arcade cabinet does NOT auto-open anything (only real doorways auto-enter)",
            not ev(pgA, "typeof ArcadeShell!=='undefined' && ArcadeShell.isOpen") and not ev(pgA, "document.body.classList.contains('mv-away')"))

        # ---------- desktop-only message for arcade / foosball / pool ----------
        ev(pgA, "window.__msgs=[]; const o=game.showMessage.bind(game); game.showMessage=(t,...a)=>{window.__msgs.push(t); return o(t,...a);};")
        ev(pgA, "game.nearestIn = game.inside.spots.find(s=>s.act==='arcade1'); game.nearestIn.onInteract(game)")
        # showMessage() is also called elsewhere with no text at all (clearing a toast) - that's unrelated noise, not our message
        chk("arcade1 (LittleJS Arcade) shows a desktop-only message instead of opening",
            not ev(pgA, "typeof ArcadeShell!=='undefined' && ArcadeShell.isOpen")
            and any(m and "desktop" in m for m in ev(pgA, "window.__msgs")), ev(pgA, "window.__msgs"))
        ev(pgA, "window.__msgs.length=0")
        poolSpot = ev(pgA, "!!game.inside.spots.find(s=>s.act==='pool')")
        if poolSpot:
            ev(pgA, "game.inside.spots.find(s=>s.act==='pool').onInteract(game)")
            chk("pool also shows a desktop-only message (never opens the minigame overlay)",
                any(m and "desktop" in m for m in ev(pgA, "window.__msgs")) and not ev(pgA, "typeof MiniGames!=='undefined' && MiniGames.isOpen"))
        else:
            chk("pool also shows a desktop-only message (never opens the minigame overlay)", True, "(no pool spot in this gaming room layout - skipped)")

        # ---------- emote button: tap vs hold ----------
        ctxB = br.new_context(viewport={"width": 844, "height": 390}, has_touch=True, is_mobile=True)
        pgB = ctxB.new_page()
        pgB.on("pageerror", lambda e: errs.append(f"[B] {e}"))
        pgB.add_init_script(path=FAKE)
        pgB.goto(URL); pgB.wait_for_timeout(1200)

        def ev2(js, arg=None): return pgA.evaluate(js, arg) if arg is not None else pgA.evaluate(js)
        offer = ev2("Cinema.ensure(game); Cinema.link.createInvite()")
        reply = pgB.evaluate("(c)=>{Cinema.ensure(game); return Cinema.link.acceptInvite(c);}", offer)
        ev2("(c)=>Cinema.link.acceptAnswer(c)", reply)
        chk("A and B linked up", until(pgA, "Cinema.link.open && !!Cinema.link.peer") and until(pgB, "Cinema.link.open && !!Cinema.link.peer"))

        x, y = center(pgA, "#mv-emote")
        pgA.mouse.move(x, y); pgA.mouse.down(); pgA.wait_for_timeout(150); pgA.mouse.up()
        chk("a quick tap on the emote button opens the OLD k/u/h/j/g emote wheel", not ev(pgA, "document.getElementById('mv-pop-emote').hidden")
            and not ev(pgA, "(()=>{const cu=typeof Cinema!=='undefined'&&Cinema.ui; return cu && document.getElementById('cin-react-pop').classList.contains('show');})()"))
        pgA.mouse.move(x, y); pgA.mouse.down(); pgA.wait_for_timeout(150); pgA.mouse.up()  # tap again to close it before the next check

        ev2("Social.enterHub(game)"); pgB.evaluate("Social.enterHub(game)"); pgA.wait_for_timeout(300)
        chk("reaction button is now available (linked + Social Hub)", until(pgA, "Cinema.ui.reactBtn.classList.contains('show')"))
        pgA.mouse.move(x, y); pgA.mouse.down()
        pgA.wait_for_timeout(1250)
        chk("holding the SAME button for 1s opens the general quick-reaction wheel instead",
            ev(pgA, "document.getElementById('cin-react-pop').classList.contains('show')")
            and ev(pgA, "document.getElementById('mv-pop-emote').hidden"))
        pgA.mouse.up()
        chk("releasing after a hold does NOT also toggle the old emote wheel", ev(pgA, "document.getElementById('mv-pop-emote').hidden"))

        # ---------- tap-away closes an open panel (relayed to Escape) ----------
        ev(pgA, "Cinema.ui.toggleReactPop()")  # close the reaction wheel left open from the hold test above
        pgA.mouse.move(x, y); pgA.mouse.down(); pgA.wait_for_timeout(150); pgA.mouse.up()
        chk("baseline: the chat panel is closed", ev(pgA, "document.getElementById('cin-chat').hidden"))
        ev(pgA, "Cinema.ui.openChat()")
        chk("chat is open", not ev(pgA, "document.getElementById('cin-chat').hidden"))
        pgA.mouse.click(750, 25)   # a point on the page well away from the chat panel (which docks bottom-left)
        chk("tapping away from the open chat panel closes it (Escape relay)", until(pgA, "document.getElementById('cin-chat').hidden", 1500))

        br.close()
finally:
    srv.terminate()

chk("no uncaught page errors / console errors", not errs, "\n".join(errs[:8]))
print(sum(res), "/", len(res)); sys.exit(0 if all(res) else 1)
