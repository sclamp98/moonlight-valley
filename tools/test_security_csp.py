"""python3 tools/test_security_csp.py  — the game must run with the production security headers from vercel.json (no CSP violations),
and the policy must really block injected inline script."""
import http.server, json, os, socketserver, sys, threading
from playwright.sync_api import sync_playwright
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
VJ = json.load(open(os.path.join(ROOT, "vercel.json"))); HDR = {h["key"]: h["value"] for h in VJ["headers"][0]["headers"]}
class H(http.server.SimpleHTTPRequestHandler):
    def __init__(s, *a, **k): super().__init__(*a, directory=ROOT, **k)
    def log_message(s, *a): pass
    def end_headers(s):
        for k, v in HDR.items(): s.send_header(k, v)
        s.send_header("Cache-Control", "no-store"); super().end_headers()
srv = socketserver.ThreadingTCPServer(("127.0.0.1", 0), H); srv.daemon_threads = True; threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{srv.server_address[1]}"
fails = []
def ok(c, m, x=""):
    print(("  PASS  " if c else "  FAIL  ") + m + (f"  [{x}]" if x != "" else ""))
    if not c: fails.append(m)
with sync_playwright() as p:
    b = p.chromium.launch()
    for mobile in (0, 1):
        print(f"== game boots and its panels open (mobile={mobile})")
        pg = b.new_page(viewport={"width": 1100, "height": 760}); logs = []; viol = []
        pg.on("console", lambda m: logs.append(m.text[:300])); pg.on("pageerror", lambda e: logs.append("PAGEERR " + str(e)[:200]))
        pg.add_init_script("window.__v=[]; document.addEventListener('securitypolicyviolation', e => window.__v.push(e.violatedDirective + ' ' + e.blockedURI), true);")
        r = pg.goto(f"{BASE}/index.html?mobile={mobile}")
        pg.wait_for_function("typeof window.game !== 'undefined' && window.game && window.game.player", timeout=20000); pg.wait_for_timeout(1500)
        if mobile == 0:
            ok("default-src 'self'" in (r.headers.get("content-security-policy") or ""), "index.html is served with the policy")
            ok(r.headers.get("x-content-type-options") == "nosniff" and r.headers.get("x-frame-options") == "DENY" and "max-age" in r.headers.get("strict-transport-security", ""), "nosniff, X-Frame-Options and HSTS present")
        pg.evaluate("Cinema.ensure(window.game); Cinema.ui.open()"); pg.wait_for_timeout(300)
        pg.evaluate("Cinema.ui.close(); Cinema.ui.openCoop()"); pg.wait_for_timeout(300)
        pg.evaluate("Cinema.ui.closeCoop(); Arcade.open()"); pg.wait_for_timeout(500)
        pg.evaluate("Arcade.close(); NeoGeo.open()"); pg.wait_for_timeout(800)
        # NeoGeo's own iframe (fr.srcdoc) is only ever created once a ROM is actually picked -- just opening the
        # picker UI (above) never builds it, so a frame-src CSP problem there would go completely unnoticed
        # unless a ROM is really loaded here, under the real production headers.
        open("/tmp/csp_test_rom.zip", "wb").write(b"PK\x03\x04hello")
        pg.set_input_files("#ngx-file", "/tmp/csp_test_rom.zip")
        pg.wait_for_function("!!document.querySelector('#ngx iframe')", timeout=5000)
        pg.wait_for_timeout(500)
        pg.evaluate("NeoGeo.close()")
        # LittleJSArcade's iframe navigates to a real same-origin page (fr.src = 'arcade-littlejs/index.html'),
        # which is exactly what a frame-src policy missing 'self' blocks -- exercised fully here, iframe and all.
        pg.evaluate("LittleJSArcade.open(window.game)")
        pg.wait_for_function("typeof LittleJSArcade!=='undefined' && LittleJSArcade.isOpen && !!document.querySelector('#ljsx-screen iframe')", timeout=5000)
        pg.wait_for_timeout(1000)
        ok(pg.evaluate("document.getElementById('ljsx-boot').hidden"), "LittleJS Arcade's iframe actually finished loading (not blocked)")
        pg.evaluate("LittleJSArcade.close()"); pg.wait_for_timeout(300)
        pg.evaluate("new Audio(); void 0"); pg.wait_for_timeout(300)
        v = pg.evaluate("window.__v"); ok(not v, "no CSP violations while playing + opening cinema / co-op / arcade / NeoGeo (ROM loaded) / LittleJS Arcade", v[:3])
        ok(not [l for l in logs if l.startswith("PAGEERR")], "no JavaScript errors", [l for l in logs if l.startswith("PAGEERR")][:2])
        if mobile == 0:
            print("== negative control: the policy really blocks injected script")
            pg.evaluate("window.__hit = 0; const s = document.createElement('script'); s.textContent = 'window.__hit = 1'; document.body.appendChild(s);"); pg.wait_for_timeout(200)
            ok(pg.evaluate("window.__hit") == 0, "an injected inline <script> does not run")
            pg.route("**/__evaltest.js", lambda r: r.fulfill(status=200, content_type="application/javascript", body="try { eval('window.__hit2 = 1'); } catch (e) { window.__hit2 = 0; }"))
            pg.evaluate("window.__hit2 = -1; const s2 = document.createElement('script'); s2.src = '/__evaltest.js'; document.body.appendChild(s2);"); pg.wait_for_timeout(500)
            ok(pg.evaluate("window.__hit2") == 0, "eval() from page script is blocked")
            # img-src / media-src / connect-src now allow any https: host on purpose (the Cinema Library lets a
            # player paste a poster image URL, a direct video link, or a subtitle URL on ANY host — there is no
            # fixed list of "supported" poster/video/subtitle hosts to allow instead). Plain http: stays blocked
            # (this game is HTTPS-only per SECURITY.md), which is still a real restriction to verify.
            pg.evaluate("window.__hit3 = 0; const i = document.createElement('img'); i.src = 'http://evil.example/x.png'; document.body.appendChild(i);"); pg.wait_for_timeout(300)
            ok(any("img-src" in x for x in pg.evaluate("window.__v")), "a plain-http (non-https) image is still blocked")
            ok(pg.evaluate("Cinema.ensure(window.game); !!Cinema.library && !!Cinema.libraryUI") is True, "Cinema Library is wired up (Store + UI exist)")
            pg.evaluate("window.__v = []; Cinema.libraryUI.openLib();"); pg.wait_for_timeout(300)
            pg.evaluate("Cinema.libraryUI.close();")
            ok(not pg.evaluate("window.__v"), "opening the Movie Library causes no CSP violations")
        pg.close()
    b.close()
srv.shutdown(); print("ALL PASSED" if not fails else f"{len(fails)} FAILED: " + "; ".join(fails)); sys.exit(1 if fails else 0)
