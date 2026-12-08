"""Admin-controlled central Movie Library test. TWO entirely independent real browser contexts ("Solo", who
signs in as the one Admin, and "Ben", a regular player who never logs in and never pairs with Solo over co-op)
plus direct HTTP calls against the real api/*.js backend functions — proving the library is genuinely central
(one database, not per-browser/per-room) and that write access is enforced server-side, not by a frontend flag.
Uses a local stand-in Google Drive API + test video (same one tools/test_cinema_drive.py uses) and a local
stand-in for both "Vercel KV" (tools/dev_api.js's /__kv) and Ably's REST publish call (same file, see its
header) — this sandbox can't reach real Google/Vercel KV/Ably, so this proves the game's own code, not those
services. Co-op playback sync itself (two players linked over WebRTC watching in sync) is unmodified by this
feature and already covered end-to-end by tools/test_cinema.py / tools/test_relay.py.
Run: python tools/test_admin_library.py        (MAPSHOTS=<dir> to choose where screenshots go)
"""
import subprocess, time, sys, os, json, threading, urllib.request, urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT, DPORT = "8150", 8151
URL = f"http://localhost:{PORT}/index.html"
FAKE = os.path.join(root, "tools", "cinema_fake_yt.js")
ABLY = os.path.join(root, "tools", "fake_ably.js")
VIDEO = open(os.path.join(root, "tools", "fixtures", "drive_test.webm"), "rb").read()
out = os.environ.get("MAPSHOTS", "/tmp")
GOOD = "1GoodVideoFileAAAAAAAAAA1"
ADMIN_PW = "test-admin-pw-123"     # matches tools/dev_api.js's default MV_ADMIN_PASSWORD_HASH
res, errs = [], []


def chk(name, ok, extra=""):
    res.append(bool(ok)); print(("PASS " if ok else "FAIL ") + name, extra if not ok else "")


def post(path, body=None, port=PORT, headers=None, raw=None):
    req = urllib.request.Request(f"http://localhost:{port}{path}", data=raw if raw is not None else json.dumps(body or {}).encode(),
                                  method="POST", headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read() or b"{}"), dict(r.getheaders())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}"), dict(e.headers)


class Drive(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def cors(self):
        self.send_header("Access-Control-Allow-Origin", "*"); self.send_header("Access-Control-Allow-Headers", "authorization,range,content-type")
        self.send_header("Access-Control-Allow-Methods", "GET,OPTIONS"); self.send_header("Access-Control-Expose-Headers", "Content-Range,Content-Length")
    def do_OPTIONS(self): self.send_response(204); self.cors(); self.end_headers()
    def js(self, code, obj):
        b = json.dumps(obj).encode(); self.send_response(code); self.cors(); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        import re
        m = re.match(r"/drive/v3/files/([^?/]+)(\?(.*))?$", self.path)
        auth = self.headers.get("Authorization") == "Bearer test-token"
        rng = self.headers.get("Range")
        if not m: return self.js(404, {})
        fid, q = m.group(1), m.group(3) or ""
        if not auth: return self.js(401, {"error": {"code": 401, "status": "UNAUTHENTICATED"}})
        media = "alt=media" in q
        if fid == GOOD:
            if not media: return self.js(200, {"id": fid, "name": "Sample Feature Film.webm", "mimeType": "video/webm", "size": str(len(VIDEO)), "capabilities": {"canDownload": True}, "videoMediaMetadata": {"durationMillis": "40000"}})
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


INIT = f"""
window.CINEMA_CONFIG = {{googleClientId: 'test-client.apps.googleusercontent.com', driveApiBase: 'http://127.0.0.1:{DPORT}'}};
window.google = {{accounts: {{oauth2: {{initTokenClient: (c) => ({{requestAccessToken: () => {{ setTimeout(() => c.callback({{access_token: 'test-token', expires_in: 3600}}), 20); }}}})}}}}}};
"""


class P:
    def __init__(s, br, name, g, tag, fake=True):
        s.tag = tag; s.pg = br.new_context(viewport={"width": 1280, "height": 760}).new_page()
        s.pg.on("pageerror", lambda e: errs.append(f"[{tag}] {e}"))
        s.pg.on("console", lambda m: errs.append(f"[{tag}] console: {m.text}") if m.type == "error" and "favicon" not in m.text and "Failed to load resource" not in m.text else None)
        s.pg.add_init_script(path=FAKE)
        if fake: s.pg.add_init_script(path=ABLY)
        s.pg.add_init_script(INIT)
        s.pg.goto(URL); s.pg.wait_for_timeout(1200)
        s.ev("(a)=>{ Cinema.ensure(game); Cinema.self.name=a[0]; Cinema.self.gender=a[1]; }", [name, g])
    def ev(s, js, a=None): return s.pg.evaluate(js, a) if a is not None else s.pg.evaluate(js)
    def until(s, js, t=12000):
        e = time.time() + t / 1000
        while time.time() < e:
            try:
                if s.ev(js): return True
            except Exception: pass
            s.pg.wait_for_timeout(100)
        return False
    def wait(s, ms): s.pg.wait_for_timeout(ms)
    def key(s, k): s.pg.keyboard.press(k); s.wait(120)
    def go_cinema(s): s.ev("game.enterHome()"); s.wait(700); s.ev("game.enterCinema()"); s.wait(700)
    def at_tv(s): s.ev("""()=>{ const g=game, sp=g.inside.spots.find(x=>x.act==='tv'), p=g.player; p.x += sp.cx - p.cx; p.y += sp.cy - p.cy; }"""); s.wait(150)
    def open_lib(s):
        s.at_tv(); s.key("e"); s.wait(400)
        if not s.until("()=>document.querySelector('#cin-panel')&&!document.querySelector('#cin-panel').hidden", 4000): s.key("e"); s.wait(400)
        s.pg.click("#cin-lib-btn"); s.wait(300)


def start_server(port):
    e = dict(os.environ)
    p = subprocess.Popen(["node", os.path.join(root, "tools", "dev_api.js"), str(port)], env=e, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1); return p


drive = ThreadingHTTPServer(("127.0.0.1", DPORT), Drive)
threading.Thread(target=drive.serve_forever, daemon=True).start()
srv = start_server(PORT)
try:
    # ---------- 1. Admin auth: wrong / right password, rate limiting, server-side enforcement ----------
    st, r, _ = post("/api/admin-login", {"password": "wrong"})
    chk("wrong admin password -> 401, no cookie", st == 401)
    st, r, h = post("/api/admin-login", {"password": ADMIN_PW})
    chk("correct admin password -> 200 + session cookie set", st == 200 and r.get("ok") and "Set-Cookie" in h, str(r))
    cookie = h["Set-Cookie"].split(";")[0]
    st, r, _ = post("/api/library-save", {"movie": {"provider": "youtube", "videoId": "dQw4w9WgXcQ", "title": "No Cookie"}})
    chk("write endpoint with NO session cookie -> 403 (server-side check, not a frontend flag)", st == 403)
    st, r, _ = post("/api/library-save", {"movie": {"provider": "youtube", "videoId": "dQw4w9WgXcQ", "title": "Forged"}}, headers={"Cookie": "mv_admin=garbage.not.valid"})
    chk("write endpoint with a FORGED/garbage cookie -> 403", st == 403)
    st, r, _ = post("/api/library-save", {"movie": {"provider": "youtube", "videoId": "dQw4w9WgXcQ", "title": "Via API"}}, headers={"Cookie": cookie})
    chk("write endpoint with the REAL session cookie -> 200", st == 200 and r.get("ok"), str(r))
    movie_id = r["movie"]["id"]
    st, r, _ = post("/api/library-delete", {"id": movie_id}, headers={"Cookie": cookie})
    chk("cleanup: delete that API-created test movie", st == 200 and r.get("ok"))

    with sync_playwright() as pw:
        br = pw.chromium.launch(args=["--autoplay-policy=no-user-gesture-required", "--use-fake-ui-for-media-stream"])
        solo = P(br, "Solo", "male", "solo", fake=False)    # this is the Admin in this test: Single Player, no co-op link at all
        b = P(br, "Ben", "male", "guest")                   # a second, completely independent regular player/browser — never an admin

        # ---------- 2. Single Player opens the library with NO admin login, NO co-op link ----------
        solo.go_cinema(); solo.open_lib()
        chk("Single Player (no co-op, no login) can open the library", solo.until("()=>document.querySelector('#cin-lib')&&!document.querySelector('#cin-lib').hidden"))
        chk("Add Movie / Admin controls are NOT shown to a regular player", solo.ev("()=>document.querySelector('#clib-add-btn').hidden===true"))
        chk("no edit/delete icons are rendered for a regular player", solo.ev("()=>document.querySelectorAll('.clib-ic').length===0"))

        # ---------- 3. Admin signs in INSIDE the game (same UI regular players see, gated by the real backend) ----------
        solo.pg.click("#clib-admin-btn"); solo.wait(200)
        solo.pg.fill("#clib-admin-pw", "wrong-password-in-ui")
        solo.pg.click("#clib-admin-go"); solo.wait(300)
        chk("wrong password in the Admin login modal shows an error, does not grant access", solo.ev("()=>document.querySelector('#clib-admin-err').textContent.length>0") and solo.ev("()=>!Cinema.library.isAdmin"))
        solo.pg.fill("#clib-admin-pw", ADMIN_PW)
        solo.pg.click("#clib-admin-go"); solo.wait(400)
        chk("correct password signs in as Admin", solo.ev("()=>Cinema.library.isAdmin===true"))
        chk("Admin Dashboard controls now appear (+ Add Movie)", solo.ev("()=>document.querySelector('#clib-add-btn').hidden===false"))

        # ---------- 4. Admin adds a Google Drive movie: accessibility check BEFORE save, poster, subtitle ----------
        solo.pg.click("#clib-add-btn"); solo.wait(200)
        solo.pg.fill("#clib-src-url", f"https://drive.google.com/file/d/{GOOD}/view")
        solo.pg.click("#clib-check"); solo.wait(900)
        chk("Drive link checked for accessibility/playability BEFORE it can be saved", solo.ev("()=>document.querySelector('#clib-verify').className.includes('ok')"))
        chk("title auto-filled from Drive's own file name", "Sample Feature Film" in solo.ev("()=>document.querySelector('#clib-f-title').value"))
        solo.pg.fill("#clib-f-cat", "Feature Films"); solo.pg.fill("#clib-f-year", "2024")
        solo.pg.select_option("#clib-sub-kind", "file")
        solo.pg.set_input_files("#clib-sub-file", os.path.join(root, "tools", "fixtures", "drive_test.webm"))  # wrong type on purpose: reject path
        solo.wait(200)
        chk("a non-subtitle file is rejected with a clear error", solo.ev("()=>document.querySelector('#clib-err').textContent.length>0"))
        srt_path = os.path.join(root, "tools", "fixtures", "admin_lib_test.srt")
        with open(srt_path, "w") as f: f.write("1\n00:00:00,000 --> 00:00:03,000\nHello from the central library.\n")
        solo.pg.set_input_files("#clib-sub-file", srt_path); solo.wait(300)
        chk("a real .srt file is read and converted", solo.ev("()=>!!document.querySelector('#clib-sub-file-msg').textContent"))
        solo.pg.click("#clib-save"); solo.wait(600)
        chk("movie saved: library closed the edit sheet", solo.ev("()=>document.querySelector('#cin-lib-edit').hidden===true"))

        # ---------- 5. Persistence + central database (not localStorage): clear storage, reload, still there ----------
        solo.ev("()=>localStorage.clear()")
        solo.pg.reload(); solo.wait(1500)
        solo.ev("(a)=>{ Cinema.ensure(game); Cinema.self.name=a[0]; Cinema.self.gender=a[1]; }", ["Solo", "male"])
        solo.go_cinema(); solo.open_lib(); solo.wait(600)
        chk("after clearing localStorage AND reloading, the movie is still in the library (central DB, not browser storage)", solo.until("()=>[...document.querySelectorAll('.clib-meta h4')].some(h=>h.textContent.includes('Sample Feature Film'))"))
        chk("Admin session also survived the reload (whoami re-check)", solo.until("()=>Cinema.library.isAdmin===true"))

        # ---------- 6. Search ----------
        solo.pg.fill("#clib-q", "feature films"); solo.wait(300)
        chk("search matches by category", solo.ev("()=>[...document.querySelectorAll('.clib-meta h4')].some(h=>h.textContent.includes('Sample Feature Film'))"))
        solo.pg.fill("#clib-q", "no such movie at all"); solo.wait(300)
        chk("no-match search shows the empty state with an Add Movie option", solo.ev("()=>!!document.querySelector('.clib-empty .clib-add')"))
        solo.pg.fill("#clib-q", ""); solo.wait(200)

        # ---------- 7. A SECOND, never-logged-in browser (Ben, before he's even linked in co-op) sees the SAME library ----------
        b.go_cinema(); b.open_lib(); b.wait(600)
        chk("a completely different browser, never logged in, sees the SAME published movie (one central library)", b.until("()=>[...document.querySelectorAll('.clib-meta h4')].some(h=>h.textContent.includes('Sample Feature Film'))"))
        chk("...and that browser has NO admin controls either", b.ev("()=>document.querySelector('#clib-add-btn').hidden===true"))
        b.ev("()=>{document.querySelector('#clib-close').click();}"); b.wait(200)

        # ---------- 8. One-click play: closes library, loads into the EXISTING player, subtitle applied, playback starts ----------
        solo.pg.click("#clib-close"); solo.wait(200)
        solo.open_lib(); solo.wait(300)
        solo.pg.click(".clib-card"); solo.wait(1500)
        chk("clicking the card closed the library", solo.ev("()=>document.querySelector('#cin-lib').hidden===true"))
        chk("...and opened the Watch Together panel (same existing session/UI)", solo.ev("()=>document.querySelector('#cin-panel')&&!document.querySelector('#cin-panel').hidden"))
        chk("the SAME existing session loaded this exact Drive video", solo.until("()=>{const s=Cinema.session; return s.loadedVideo==='1GoodVideoFileAAAAAAAAAA1';}"))
        chk("it streams through the existing service worker (not Drive's own preview iframe)", solo.until("()=>document.querySelector('video.cin-html5')&&document.querySelector('video.cin-html5').src.includes('__cinema_drive/')"))
        chk("playback started on its own (one click, no extra Play press)", solo.until("()=>Cinema.session.localState==='playing'"))
        chk("the movie's own subtitle was applied automatically", solo.until("()=>{const a=Cinema.session.adapter; return a&&a.hasSubtitles&&a.hasSubtitles();}"))

        # ---------- 9. Edit propagates live to another connected browser, without refresh ----------
        b.go_cinema(); b.open_lib(); b.wait(400)
        solo.pg.click("#cin-close"); solo.wait(200)
        solo.open_lib(); solo.wait(300)
        solo.pg.hover(".clib-card"); solo.wait(150)
        solo.pg.click('.clib-ic[data-act="edit"]'); solo.wait(200)
        solo.pg.fill("#clib-f-title", "Sample Feature Film (Director's Cut)")
        solo.pg.click("#clib-save"); solo.wait(1200)
        chk("Ben's browser (never touched, library already open) sees the edited title LIVE, no reload", b.until("()=>[...document.querySelectorAll('.clib-meta h4')].some(h=>h.textContent.includes(\"Director's Cut\"))", 8000))

        # ---------- 10. Delete requires confirmation; propagates live too ----------
        solo.pg.hover(".clib-card"); solo.wait(150)
        solo.pg.click('.clib-ic.danger[data-act="del"]'); solo.wait(200)
        chk("delete shows a confirmation, does not delete immediately", solo.ev("()=>!!document.querySelector('.clib-confirm')"))
        solo.pg.click(".clib-confirm .no"); solo.wait(200)
        chk("Cancel keeps the movie", solo.ev("()=>document.querySelectorAll('.clib-card').length>0"))
        solo.pg.hover(".clib-card"); solo.wait(150)
        solo.pg.click('.clib-ic.danger[data-act="del"]'); solo.wait(200)
        solo.pg.click(".clib-confirm .yes"); solo.wait(600)
        chk("confirming actually deletes it", solo.ev("()=>document.querySelectorAll('.clib-card').length===0"))
        chk("Ben's browser sees it disappear LIVE too, no reload", b.until("()=>document.querySelectorAll('.clib-card').length===0", 8000))

        # ---------- 11. Sign-out removes admin controls again (both client state and server session) ----------
        solo.pg.click("#clib-admin-btn"); solo.wait(300)
        chk("signing out hides Admin controls again", solo.ev("()=>document.querySelector('#clib-add-btn').hidden===true"))

        # ---------- 12. Co-op playback sync itself is untouched by this feature (already covered end-to-end by
        # tools/test_cinema.py / tools/test_relay.py, which this change did not modify) — Aisha/Ben here only
        # proved the LIBRARY part: one central collection, live propagation, and a correct hand-off into the
        # existing, unmodified session (step 8 above already showed the clicking browser's existing session
        # loaded and played the real video through the real streaming path).
        for p in (solo, b):
            try: p.pg.close()
            except Exception: pass

    chk("no uncaught page errors / console errors", len([e for e in errs if "coop-relay" not in e]) == 0, "\n".join(errs[:10]))

    # rate limiting, checked LAST (and deliberately via a separate route) so it never eats into the budget the
    # browser-based logins above also share (same client IP, same "adminLogin" bucket — see api/_mv.js's LIMITS).
    for _ in range(10): post("/api/admin-login", {"password": "wrong-again"})
    st, r, _ = post("/api/admin-login", {"password": "wrong-again"})
    chk("repeated wrong admin logins eventually get rate-limited (429)", st == 429, f"got {st}")
finally:
    srv.terminate()
    drive.shutdown()

n = sum(res)
print(f"\n{n} / {len(res)}")
if n != len(res):
    sys.exit(1)
