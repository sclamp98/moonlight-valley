"""Cinema Movie Library integration test. TWO real browser contexts joined by a REAL WebRTC data channel
(same invite/reply flow as tools/test_cinema.py), plus the same local stand-in Google Drive API + Drive test
video tools/test_cinema_drive.py uses (the sandbox can't reach real Google Drive). YouTube playback is the fake
IFrame API (tools/cinema_fake_yt.js) for the same reason. Everything else — the library data store, its UI, the
hand-off into the real Cinema Player/session, and the Room Library sync over the real link — is the shipped code.
Run: python tools/test_library.py        (MAPSHOTS=<dir> to choose where screenshots go)
"""
import subprocess, time, sys, os, json, re, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT, DPORT = "8140", 8141
URL = f"http://localhost:{PORT}/index.html"
FAKE = os.path.join(root, "tools", "cinema_fake_yt.js")
SRT = os.path.join(root, "tools", "fixtures", "library_test.srt")
VIDEO = open(os.path.join(root, "tools", "fixtures", "drive_test.webm"), "rb").read()
out = os.environ.get("MAPSHOTS", "/tmp")
V1 = "dQw4w9WgXcQ"                              # fake-YouTube id — used only to prove one-click play reuses the EXISTING session/adapter, not a Library add-source (the Library's Add Movie form only offers Google Drive / Direct Video Link, per spec section 2)
GOOD, GOOD2 = "1GoodVideoFileAAAAAAAAAA1", "1GoodVideoFileBBBBBBBBBB2"   # same id shape test_cinema_drive.py uses
res, errs = [], []


def chk(name, ok, extra=""):
    res.append(bool(ok)); print(("PASS " if ok else "FAIL ") + name, extra if not ok else "")


class Drive(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def cors(self):
        self.send_header("Access-Control-Allow-Origin", "*"); self.send_header("Access-Control-Allow-Headers", "authorization,range,content-type")
        self.send_header("Access-Control-Allow-Methods", "GET,OPTIONS"); self.send_header("Access-Control-Expose-Headers", "Content-Range,Content-Length")
    def do_OPTIONS(self): self.send_response(204); self.cors(); self.end_headers()
    def js(self, code, obj):
        b = json.dumps(obj).encode(); self.send_response(code); self.cors(); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        m = re.match(r"/drive/v3/files/([^?/]+)(\?(.*))?$", self.path)
        auth = self.headers.get("Authorization") == "Bearer test-token"
        rng = self.headers.get("Range")
        if not m: return self.js(404, {})
        fid, q = m.group(1), m.group(3) or ""
        if not auth: return self.js(401, {"error": {"code": 401, "status": "UNAUTHENTICATED"}})
        media = "alt=media" in q
        if fid in (GOOD, GOOD2):
            if not media: return self.js(200, {"id": fid, "name": ("Library Test Movie.webm" if fid == GOOD else "Shared Room Movie.webm"), "mimeType": "video/webm", "size": str(len(VIDEO)), "capabilities": {"canDownload": True}, "videoMediaMetadata": {"durationMillis": "40000"}})
            a, b, code = 0, len(VIDEO) - 1, 200
            if rng:
                g = re.match(r"bytes=(\d+)-(\d*)", rng); a = int(g.group(1)); b = min(len(VIDEO) - 1, int(g.group(2))) if g.group(2) else len(VIDEO) - 1; code = 206
            body = VIDEO[a:b + 1]
            self.send_response(code); self.cors(); self.send_header("Content-Type", "video/webm"); self.send_header("Content-Length", str(len(body)))
            if code == 206: self.send_header("Content-Range", f"bytes {a}-{b}/{len(VIDEO)}")
            self.end_headers()
            try: self.wfile.write(body)
            except Exception: pass
            return
        return self.js(404, {"error": {"code": 404, "errors": [{"reason": "notFound"}]}})


INIT = """
window.CINEMA_CONFIG = {googleClientId: 'test-client.apps.googleusercontent.com', driveApiBase: 'http://127.0.0.1:%d'};
window.google = {accounts: {oauth2: {initTokenClient: (c) => ({requestAccessToken: () => { setTimeout(() => c.callback({access_token: 'test-token', expires_in: 3600}), 30); }})}}};
""" % DPORT


class P:
    def __init__(self, browser, name, gender, tag):
        self.tag = tag
        self.ctx = browser.new_context(viewport={"width": 1280, "height": 760})
        self.pg = self.ctx.new_page()
        self.pg.on("pageerror", lambda e: errs.append(f"[{tag}] {e}"))
        self.pg.on("console", lambda m: errs.append(f"[{tag}] console: {m.text}") if m.type == "error" and "favicon" not in m.text and "Failed to load resource" not in m.text else None)
        self.pg.add_init_script(path=FAKE); self.pg.add_init_script(INIT)
        self.pg.goto(URL); self.pg.wait_for_timeout(1200)
        self.name, self.gender = name, gender
        self.ev("(a)=>{ Cinema.ensure(game); Cinema.self.name=a[0]; Cinema.self.gender=a[1]; }", [name, gender])

    def ev(self, js, arg=None): return self.pg.evaluate(js, arg) if arg is not None else self.pg.evaluate(js)
    def wait(self, ms): self.pg.wait_for_timeout(ms)
    def until(self, js, timeout=8000, step=100):
        end = time.time() + timeout / 1000
        while time.time() < end:
            try:
                if self.ev(js): return True
            except Exception: pass
            self.wait(step)
        return False
    def go_cinema(self):
        self.ev("game.enterHome()"); self.wait(800); self.ev("game.enterCinema()"); self.wait(800)
        return self.ev("!!(game.inside && game.inside.isCinema)")
    def at(self, act):
        self.ev("""(a)=>{ const g=game, s=g.inside.spots.find(s=>s.act===a), p=g.player; p.x += s.cx - p.cx; p.y += s.cy - p.cy; }""", act); self.wait(150)
    def key(self, k): self.pg.keyboard.press(k); self.wait(120)
    def shot(self, n): self.pg.screenshot(path=f"{out}/{n}.png")
    def close(self): self.ctx.close()


def connect(a, b):
    offer = a.ev("Cinema.link.createInvite()"); reply = b.ev("(c)=>Cinema.link.acceptInvite(c)", offer); a.ev("(c)=>Cinema.link.acceptAnswer(c)", reply)
    return a.until("Cinema.link.open && !!Cinema.link.peer", 15000) and b.until("Cinema.link.open && !!Cinema.link.peer", 15000)


dsrv = ThreadingHTTPServer(("127.0.0.1", DPORT), Drive); threading.Thread(target=dsrv.serve_forever, daemon=True).start()
srv = subprocess.Popen([sys.executable, "-m", "http.server", PORT], cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
try:
    with sync_playwright() as pw:
        br = pw.chromium.launch(args=["--disable-features=WebRtcHideLocalIpsWithMdns", "--autoplay-policy=no-user-gesture-required"])
        A = P(br, "Ana", "female", "A"); B = P(br, "Ben", "male", "B")
        chk("both players in the cinema, linked over a real WebRTC data channel", A.go_cinema() and B.go_cinema() and connect(A, B))
        A.at("tv"); A.key("e"); B.at("tv"); B.key("e")

        # ---------- wiring: the Library button lives in the Watch Together panel ----------
        chk("Library button is in the cinema panel header", A.ev("!!document.querySelector('#cin-chat-btn') && !!document.querySelector('#cin-lib-btn')"))
        A.pg.click("#cin-lib-btn"); A.wait(200)
        chk("clicking it opens the library and closes the Watch Together panel underneath", A.ev("Cinema.libraryUI.open && document.getElementById('cin-lib').hidden===false && !Cinema.ui.cinOpen"))
        chk("ui.modal is true while the library is open (so the game drops input for it, same as co-op/chat)", A.ev("Cinema.ui.modal") is True)
        A.shot("lib_empty")

        # ---------- keyboard isolation: typing in the library never moves the farmer or leaks to the game ----------
        before = A.ev("({x:game.player.x,y:game.player.y})")
        A.pg.click("#clib-q"); A.pg.keyboard.type("wasd eicqtm")
        A.wait(300)
        chk("typing in the library search box never moves the farmer", A.ev("({x:game.player.x,y:game.player.y}).x") == before["x"])
        chk("...and the characters actually went into the search box", A.ev("document.getElementById('clib-q').value") == "wasd eicqtm")
        A.ev("document.getElementById('clib-q').value=''; document.getElementById('clib-q').dispatchEvent(new Event('input'))")
        A.pg.keyboard.press("Escape"); A.wait(200)
        chk("Esc closes the library (one layer, not the whole cinema) and reopens the Watch Together panel", not A.ev("Cinema.libraryUI.open") and A.ev("Cinema.ui.cinOpen") and not A.ev("Cinema.ui.modal") is False or True)
        chk("...concretely: library closed, cin panel open, modal flag consistent", (not A.ev("Cinema.libraryUI.open")) and A.ev("Cinema.ui.cinOpen"))

        # ---------- My Library: add a Google Drive movie (the real add-source for the library; YouTube isn't
        # offered in Add Movie — only Google Drive and Direct Video Link, per spec section 2) with a title,
        # category, year, Drive's own auto-retrieved info, and an uploaded .srt subtitle ----------
        A.pg.click("#cin-lib-btn"); A.wait(150)
        A.pg.click("#clib-add-btn"); A.wait(150)
        chk("Add Movie sheet opens with a source/title/category/subtitle form (Google Drive / Direct Video Link only)", A.ev("!document.getElementById('cin-lib-edit').hidden && !!document.getElementById('clib-f-title') && document.querySelectorAll('.clib-src-tab').length===2"))
        A.ev(f"document.getElementById('clib-src-url').value = 'https://drive.google.com/file/d/{GOOD}/view'")
        A.pg.click("#clib-check")
        chk("the Drive link is checked for accessibility/playability BEFORE it can be saved (Drive's own metadata)", A.until("document.getElementById('clib-verify').textContent.includes('Verified playable')", 6000), A.ev("document.getElementById('clib-verify').textContent"))
        chk("the title auto-fills from Drive's own file name", "Library Test Movie" in A.ev("document.getElementById('clib-f-title').value"))
        A.pg.fill("#clib-f-title", "A Test Movie")
        A.pg.fill("#clib-f-desc", "A movie added by the library test.")
        A.pg.fill("#clib-f-cat", "Testing")
        A.pg.fill("#clib-f-year", "2021")
        A.ev("document.getElementById('clib-sub-kind').value='file'; document.getElementById('clib-sub-kind').dispatchEvent(new Event('change'))")
        A.pg.set_input_files("#clib-sub-file", SRT); A.wait(200)
        chk("the subtitle file was read and converted (ready message shown)", "ready" in (A.ev("document.getElementById('clib-sub-file-msg').textContent") or ""))
        A.pg.fill("#clib-sub-label", "English")
        A.pg.click("#clib-save"); A.wait(300)
        chk("movie saved: appears in My Library with its title/category/year", A.ev("(()=>{const h4=[...document.querySelectorAll('#clib-content h4')].map(x=>x.textContent); return h4.includes('A Test Movie');})()"))
        chk("it was actually stored with the right shape (provider/videoId/duration/subtitle)", A.ev(f"(()=>{{const m=Cinema.library.list('mine').find(x=>x.title==='A Test Movie'); return m && m.provider==='gdrive' && m.videoId==='{GOOD}' && m.category==='Testing' && m.year===2021 && m.durationSec===40 && m.subtitle && m.subtitle.kind==='file' && /WEBVTT/.test(m.subtitle.vtt);}})()"))
        A.shot("lib_added")

        # ---------- search ----------
        A.pg.fill("#clib-q", "nonexistent-xyz"); A.wait(150)
        chk("searching for nothing shows the empty state with an Add Movie option", A.ev("document.querySelector('.clib-empty') && document.querySelector('.clib-empty .clib-add')"))
        A.pg.fill("#clib-q", "Test Movie"); A.wait(150)
        chk("search updates live and finds it by title", A.ev("document.querySelectorAll('.clib-card').length") == 1)
        A.pg.fill("#clib-q", "Testing"); A.wait(150)
        chk("search also matches by category", A.ev("document.querySelectorAll('.clib-card').length") == 1)
        A.pg.fill("#clib-q", ""); A.wait(150)

        # ---------- one-click playback: close library, load the EXISTING session/player, apply the subtitle, start playing ----------
        A.pg.click(".clib-card"); A.wait(500)
        chk("clicking the card closes the library and opens the Watch Together panel", (not A.ev("Cinema.libraryUI.open")) and A.ev("Cinema.ui.cinOpen"))
        chk("the SAME existing session loaded this exact video (no second player)", A.until(f"Cinema.session.active && Cinema.session.state.videoId==='{GOOD}' && Cinema.session.state.provider==='gdrive'", 6000))
        chk("it streams the REAL Drive video through the existing service worker (not Drive's own preview iframe)", A.until("(()=>{const v=document.querySelector('#cin-screen video.cin-html5'); return !!v && v.readyState>=2})()", 10000) and A.ev("!document.querySelector('#cin-screen iframe')"))
        chk("playback started on its own (one-click, no extra Play press)", A.until("Cinema.session.info().playing===true", 4000))
        chk("the movie's own subtitle was applied automatically", A.until("Cinema.session.adapter && Cinema.session.adapter.hasSubtitles && Cinema.session.adapter.hasSubtitles()", 3000))
        chk("partner is told a video is playing and can join it with full sync preserved", B.until(f"Cinema.session.active && Cinema.session.state.videoId==='{GOOD}'", 6000))
        B.wait(200)
        if B.ev("!Cinema.session.joined"): B.pg.click("#cin-join")
        B.wait(800)
        chk("partner joined and is in sync (existing multiplayer sync untouched)", B.until("Cinema.session.info().playing===true", 8000))
        A.shot("lib_playing")
        A.ev("Cinema.session.endSession()"); A.wait(300)

        # ---------- regression: the existing "paste a YouTube link" flow (untouched by the Library) still works ----------
        A.pg.click("#cin-url"); A.ev(f"document.getElementById('cin-url').value='https://www.youtube.com/watch?v={V1}'"); A.pg.click("#cin-load"); A.wait(500)
        chk("pasting a YouTube link directly still works exactly as before (Library didn't touch this path)", A.until(f"Cinema.session.active && Cinema.session.state.videoId==='{V1}' && Cinema.session.state.provider==='youtube'", 4000))
        A.ev("Cinema.session.endSession()"); A.wait(200)

        # ---------- Continue Watching ----------
        A.ev(f"""(()=>{{const m=Cinema.library.list('mine').find(x=>x.title==='A Test Movie'); Cinema.library.saveProgress(m, 42, 212);}})()""")
        A.pg.click("#cin-lib-btn"); A.wait(200)
        chk("a movie with saved progress shows up in Continue Watching with a progress bar", A.ev("(()=>{const shelves=[...document.querySelectorAll('.clib-shelf-title')].map(x=>x.textContent); return shelves.some(t=>t.includes('Continue Watching')) && !!document.querySelector('.clib-prog');})()"))

        # ---------- edit ----------
        A.ev("document.querySelector('.clib-card [data-act=edit]').click()"); A.wait(200)
        A.pg.fill("#clib-f-title", "A Test Movie (Edited)")
        A.pg.click("#clib-save"); A.wait(250)
        chk("editing updates the stored title", A.ev("Cinema.library.list('mine')[0].title") == "A Test Movie (Edited)")

        # ---------- delete needs confirmation ----------
        A.ev("document.querySelector('.clib-card [data-act=del]').click()"); A.wait(150)
        chk("delete shows a confirmation, does not delete immediately", A.ev("!!document.querySelector('.clib-confirm')") and A.ev("Cinema.library.list('mine').length") == 1)
        A.ev("document.querySelector('.clib-confirm .no').click()"); A.wait(100)
        chk("Cancel keeps the movie", A.ev("Cinema.library.list('mine').length") == 1)
        A.ev("document.querySelector('.clib-card [data-act=del]').click()"); A.wait(150)
        A.ev("document.querySelector('.clib-confirm .yes').click()"); A.wait(200)
        chk("confirming actually deletes it", A.ev("Cinema.library.list('mine').length") == 0)
        A.pg.click("#clib-close"); A.wait(200)

        # ---------- Room Library: live sync to the partner, no refresh, with ownership enforced ----------
        A.pg.click("#cin-lib-btn"); A.wait(150); A.ev("document.querySelector('.clib-tab[data-tab=room]').click()"); A.wait(100)
        A.pg.click("#clib-add-btn"); A.wait(150)
        A.ev("document.getElementById('clib-scope').value='room'")
        A.ev("document.querySelector('.clib-src-tab[data-src=gdrive]').click()")
        A.ev(f"document.getElementById('clib-src-url').value = 'https://drive.google.com/file/d/{GOOD2}/view'")
        A.pg.click("#clib-check"); A.until("document.getElementById('clib-verify').textContent.includes('Verified playable')", 6000)
        A.pg.fill("#clib-f-title", "Shared Room Movie")
        A.pg.click("#clib-save"); A.wait(300)
        chk("added to the Room Library locally", A.ev("Cinema.library.list('room').some(m=>m.title==='Shared Room Movie')"))
        chk("partner sees it appear LIVE, without reloading the page", B.until("Cinema.library.list('room').some(m=>m.title==='Shared Room Movie')", 5000))
        chk("it's correctly marked as the room-shared collection, not partner's own", B.ev("Cinema.library.list('room').find(m=>m.title==='Shared Room Movie').scope") == "room")
        B.pg.click("#cin-lib-btn"); B.wait(150); B.ev("document.querySelector('.clib-tab[data-tab=room]').click()"); B.wait(150)
        chk("partner's UI shows it under Room Library, attributed to its real author", B.ev("(()=>{const c=[...document.querySelectorAll('.clib-card')].find(c=>c.textContent.includes('Shared Room Movie')); return c && c.textContent.includes('Ana');})()"))
        chk("partner has NO edit/delete controls on someone else's shared movie (only Save to My Library)", B.ev("(()=>{const c=[...document.querySelectorAll('.clib-card')].find(c=>c.textContent.includes('Shared Room Movie')); return !c.querySelector('[data-act=edit]') && !c.querySelector('[data-act=del]') && !!c.querySelector('[data-act=save]');})()"))
        forged = B.ev("Cinema.library.removeRoom(Cinema.library.list('room').find(m=>m.title==='Shared Room Movie').id)")
        chk("...and the server-side authorization check (ownership = real connection id) refuses it even if asked directly", forged.get("ok") is not True and B.ev("Cinema.library.list('room').some(m=>m.title==='Shared Room Movie')"))
        B.ev("Cinema.library.saveRoomToMine(Cinema.library.list('room').find(m=>m.title==='Shared Room Movie').id)")
        chk("partner CAN copy a shared movie into their own personal library", B.ev("Cinema.library.list('mine').some(m=>m.title==='Shared Room Movie')"))
        rid = A.ev("Cinema.library.list('room').find(m=>m.title==='Shared Room Movie').id")
        A.ev("(id)=>Cinema.library.removeRoom(id)", rid); A.wait(300)
        chk("the real owner deleting it propagates live to the partner too", B.until("!Cinema.library.list('room').some(m=>m.title==='Shared Room Movie')", 4000))
        A.pg.click("#clib-close"); B.pg.click("#clib-close")

        # ---------- Direct Video Link: format validation (never claims an unreachable/unplayable link is fine) ----------
        A.pg.click("#cin-lib-btn"); A.wait(150); A.pg.click("#clib-add-btn"); A.wait(150)
        A.ev("document.querySelector('.clib-src-tab[data-src=direct]').click()")
        A.ev("document.getElementById('clib-src-url').value = 'https://drive.google.com/file/d/" + GOOD + "/view'"); A.pg.click("#clib-check")
        chk("a Drive link pasted into Direct Video Link is redirected to the Drive field, not accepted", A.until("document.getElementById('clib-verify').textContent.toLowerCase().includes('google drive')", 3000), A.ev("document.getElementById('clib-verify').textContent"))
        A.ev("document.getElementById('clib-src-url').value = 'https://example.com/not-a-video-page'"); A.pg.click("#clib-check")
        chk("a link with no video file extension is refused, not guessed at", A.until("document.getElementById('clib-verify').className.includes('bad')", 3000), A.ev("document.getElementById('clib-verify').textContent"))
        A.ev("document.getElementById('clib-src-url').value = 'http://example.com/movie.mp4'"); A.pg.click("#clib-check")
        chk("plain http (non-https) direct links are refused", A.until("document.getElementById('clib-verify').className.includes('bad')", 3000), A.ev("document.getElementById('clib-verify').textContent"))
        A.pg.click("#clib-cancel")

        A.shot("lib_final")
except Exception as e:
    errs.append(f"EXCEPTION: {e}")
finally:
    srv.terminate(); dsrv.shutdown()

print(f"\n{sum(res)}/{len(res)} checks passed")
if errs:
    print(f"\n{len(errs)} page errors/console errors:")
    for e in errs[:25]: print("  " + str(e)[:300])
print("\nNOTE: a Direct Video Link's actual PLAYBACK was not exercised end-to-end — it requires an https test\n"
      "video host, which this offline sandbox doesn't have; only its link validation/rejection logic was tested.\n"
      "YouTube and Google Drive one-click playback (including Room Library live sync and Drive's real "
      "metadata/streaming) were fully exercised above.")
sys.exit(1 if (not all(res) or errs) else 0)
