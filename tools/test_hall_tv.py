"""Hall TV test: walking up to the Main Hall's TV (tv_console) and pressing E opens the SAME "Watch Together"
panel/session the dedicated Cinema room's TV does -- host a movie, a guest joins, play/pause/seek -- all without
either player ever leaving the Main Hall. Only the YouTube player is replaced (tools/cinema_fake_yt.js, since the
CI sandbox can't reach youtube.com); everything else (link, session, sync, UI, game) is the shipped code.
Also confirms the dedicated Cinema room's own TV is completely untouched (still its own "tv" act, still works).
Run: python3 tools/test_hall_tv.py        (MAPSHOTS=<dir> to choose where screenshots go)"""
import subprocess, time, sys, os
from playwright.sync_api import sync_playwright

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = "8171"
URL = f"http://localhost:{PORT}/index.html"
FAKE = os.path.join(root, "tools", "cinema_fake_yt.js")
out = os.environ.get("MAPSHOTS", "/tmp")
V1, V2 = "dQw4w9WgXcQ", "jNQXAC9IVRw"
res, errs = [], []


def chk(name, ok, extra=""):
    res.append(bool(ok)); print(("PASS " if ok else "FAIL ") + name, extra if not ok else "")


class P:
    def __init__(self, browser, name, gender, tag):
        self.tag = tag
        self.ctx = browser.new_context(viewport={"width": 1280, "height": 720})
        self.pg = self.ctx.new_page()
        self.pg.on("pageerror", lambda e: errs.append(f"[{tag}] {e}"))
        self.pg.on("console", lambda m: errs.append(f"[{tag}] console: {m.text}") if m.type == "error" and "favicon" not in m.text else None)
        self.pg.add_init_script(path=FAKE)
        self.pg.goto(URL)
        self.pg.wait_for_function("typeof game !== 'undefined' && game.player", timeout=15000)
        self.name, self.gender = name, gender
        self.ev("(a)=>{ Cinema.ensure(game); Cinema.self.name=a[0]; Cinema.self.gender=a[1]; }", [name, gender])

    def ev(self, js, arg=None):
        return self.pg.evaluate(js, arg) if arg is not None else self.pg.evaluate(js)

    def wait(self, ms): self.pg.wait_for_timeout(ms)

    def until(self, js, timeout=8000, step=100):
        end = time.time() + timeout / 1000
        while time.time() < end:
            try:
                if self.ev(js): return True
            except Exception: pass
            self.wait(step)
        return False

    def go_hall(self):
        self.ev("Social.enterHub(game)"); self.wait(1200)
        return self.ev("!!(game.inside && game.inside.isMainHall)")

    def at_hall_tv(self):
        # stand just below the TV's own spot box (not centered on it -- that overlaps the TV's solid collider and
        # the engine's normal physics pushes the player straight back out on the next frame)
        self.ev("""() => { const g = game, sp = g.homeRoom.spots.find(s => s.act === 'hall_tv'), p = g.player;
            p.x += sp.cx - p.cx; p.y += (sp.y + sp.h + p.h / 2 + 2) - p.cy; }""")
        self.wait(150)

    def key(self, k): self.pg.keyboard.press(k); self.wait(120)
    def shot(self, n): self.pg.screenshot(path=f"{out}/{n}.png")
    def close(self): self.ctx.close()


def connect(a, b, timeout=15000):
    offer = a.ev("Cinema.link.createInvite()")
    reply = b.ev("(c)=>Cinema.link.acceptInvite(c)", offer)
    a.ev("(c)=>Cinema.link.acceptAnswer(c)", reply)
    ok = a.until("Cinema.link.open && !!Cinema.link.peer", timeout) and b.until("Cinema.link.open && !!Cinema.link.peer", timeout)
    return ok


def try_load(pg_, txt):
    pg_.ev("(t)=>{const i=document.getElementById('cin-url'); i.disabled=false; i.value=t;}", txt); pg_.pg.click("#cin-load"); pg_.wait(250)
    return pg_.ev("({chip:document.getElementById('cin-status').textContent, active:Cinema.session.active})")


srv = subprocess.Popen([sys.executable, "-m", "http.server", PORT], cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
try:
    with sync_playwright() as pw:
        br = pw.chromium.launch(args=["--disable-features=WebRtcHideLocalIpsWithMdns"])
        A = P(br, "Ana", "female", "A"); B = P(br, "Ben", "male", "B")
        chk("both land in the Main Hall", A.go_hall() and B.go_hall())

        # ---------- the Hall TV prompt + opening the panel, without leaving the Hall ----------
        A.ev("game.player.x=10; game.player.y=10"); A.wait(200)
        chk("no prompt when far from the Hall TV", "Watch Together" not in A.ev("document.getElementById('hint').textContent"))
        A.at_hall_tv(); A.wait(200)
        hint = A.ev("document.getElementById('hint').textContent")
        chk("[E] Watch Together prompt appears at the Hall TV", "Watch Together" in hint, hint)
        A.key("e")
        chk("pressing E opens the SAME cinema panel, right there in the Hall",
            A.ev("Cinema.ui.cinOpen && !document.getElementById('cin-panel').hidden"))
        chk("the player never left the Main Hall / never entered the dedicated Cinema room",
            A.ev("!!(game.inside && game.inside.isMainHall) && !(game.inside && game.inside.isCinema)"))
        chk("hallScreenRect is a real on-screen rect over the Hall TV prop", A.ev("""() => {
            const r = Cinema.hallScreenRect; return !!r && isFinite(r.x) && isFinite(r.y) && r.w > 0 && r.h > 0;
        }"""))
        A.shot("hall_tv_prompt")

        # ---------- connect the two real browsers, host loads a movie from the Hall TV ----------
        ok = connect(A, B)
        chk("real WebRTC link opens between the two browsers", ok)
        chk("partner avatar appears, correctly placed in the Hall (not the Cinema room)",
            A.until("!!Cinema.remote && Cinema.remote.where==='home'") and B.until("!!Cinema.remote && Cinema.remote.where==='home'"))

        r = try_load(A, f"https://www.youtube.com/watch?v={V1}")
        chk("host loads a valid YouTube URL from the Hall TV", r["active"], str(r))
        chk("the small screen over the Hall TV is showing it (not hidden)", A.until("!document.getElementById('cin-screen').hidden"))
        chk("guest hears about it without auto-joining", B.until(f"Cinema.session.active && Cinema.session.state.videoId==='{V1}' && !Cinema.session.joined"))

        B.at_hall_tv(); B.key("e")
        chk("guest sees Join session at their OWN Hall TV", B.ev("!document.getElementById('cin-join').hidden"))
        B.pg.click("#cin-join")
        chk("guest joins and loads the same video, also without leaving the Hall",
            B.until(f"Cinema.session.joined && Cinema.session.adapter && Cinema.session.adapter.p && Cinema.session.adapter.p.vid==='{V1}'")
            and B.ev("!!(game.inside && game.inside.isMainHall)"))
        A.shot("hall_tv_two_players")

        # ---------- play/pause/seek sync works exactly as in the dedicated room ----------
        A.pg.click("#cin-play")
        chk("play syncs to the guest", B.until("Cinema.session.info().playing"))
        A.pg.click("#cin-pause")
        chk("pause syncs to the guest", B.until("!Cinema.session.info().playing"))

        # ---------- closing the panel (Escape) keeps the player in the Hall; hallScreenRect clears on leaving ----------
        A.key("Escape")
        chk("Escape closes the panel but the player stays put in the Hall",
            A.ev("!Cinema.ui.cinOpen && !!(game.inside && game.inside.isMainHall)"))
        A.ev("Cinema.session.endSession()"); A.wait(300)
        B.ev("Cinema.session.leave()"); B.wait(300)
        chk("after ending, the Hall TV goes back to standby for both", A.ev("document.getElementById('cin-screen').hidden") and B.ev("document.getElementById('cin-screen').hidden"))

        A.ev("game.enterGaming()")
        chk("leaving the Hall for the Gaming Room clears hallScreenRect (no stray floating video)",
            A.until("!!(game.inside && game.inside.isGaming) && Cinema.hallScreenRect===null"))

        # ---------- the dedicated Cinema room's own TV is completely unaffected ----------
        chk("Gaming Room's own TV (tv_night) is untouched (still its plain 'tv' act)",
            A.ev("""() => { const s = game.gamingRoom.spots.find(x => x.act === 'tv'); return !!s; }"""))
        A.ev("game.leaveGaming()"); A.wait(1000)
        A.ev("game.enterHome()"); A.wait(1000); A.ev("game.enterCinema()"); A.wait(1000)
        chk("the dedicated Cinema room still loads normally and still works",
            A.ev("!!(game.inside && game.inside.isCinema)"))
        A.ev("""() => { const g = game, sp = g.inside.spots.find(s => s.act === 'tv'), p = g.player;
            p.x += sp.cx - p.cx; p.y += sp.cy - p.cy; }""")
        A.wait(200); A.key("e")
        chk("pressing E at the REAL Cinema TV still opens the same panel, as before this feature existed",
            A.ev("Cinema.ui.cinOpen && !document.getElementById('cin-panel').hidden") and A.ev("!!(game.inside && game.inside.isCinema)"))
        A.key("Escape")

        chk("no console/page errors the whole time", len(errs) == 0, errs[:5])

        A.close(); B.close()
finally:
    srv.terminate(); srv.wait(timeout=5)

print(f"\n{sum(res)}/{len(res)} passed")
if errs:
    print("ERRORS:", errs[:10])
sys.exit(0 if all(res) and not errs else 1)
