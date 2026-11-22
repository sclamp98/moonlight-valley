"""python3 tools/test_security_xss.py [ROOT]   — a malicious save file must not run script on the game's origin.
ROOT (default: the repo) can point at another copy of the game, e.g. the old code, to prove the attack worked before the fix."""
import http.server, json, os, socketserver, sys, threading
from playwright.sync_api import sync_playwright
ROOT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), ".."))
class Q(http.server.SimpleHTTPRequestHandler):
    def __init__(s, *a, **k): super().__init__(*a, directory=ROOT, **k)
    def log_message(s, *a): pass
srv = socketserver.ThreadingTCPServer(("127.0.0.1", 0), Q); srv.daemon_threads = True; threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{srv.server_address[1]}"
PAY = 'x"><img src=x onerror="window.__xss=(window.__xss||0)+1">'
fails = []
def ok(c, m, x=""):
    print(("  PASS  " if c else "  FAIL  ") + m + (f"  [{x}]" if x != "" else "")); 
    if not c: fails.append(m)
def save(pid, name="Eve", gender="male"):
    return json.dumps({"profile": {"id": pid, "name": name, "gender": gender, "created": 1}, "savedAt": 5, "day": 2, "coins": 7, "mapVersion": 4})
with sync_playwright() as p:
    b = p.chromium.launch(); 
    def page():
        c = b.new_context(); pg = c.new_page(); pg.on("dialog", lambda d: d.dismiss()); return pg
    print("== a save file with a hostile id / name")
    pg = page(); pg.goto(BASE + "/index.html?menu"); pg.wait_for_selector("#imp", state="attached")
    pg.set_input_files("#imp", files=[{"name": "evil.json", "mimeType": "application/json", "buffer": save(PAY, "<img src=x onerror=window.__xss=9>Bob").encode()}])
    pg.wait_for_timeout(800)
    ok(pg.evaluate("!window.__xss"), "no script ran (onerror payload in the id / name)", pg.evaluate("window.__xss"))
    ok(pg.evaluate("document.querySelectorAll('#title img[src=x]').length") == 0, "no injected element in the page")
    ok(pg.evaluate("document.querySelectorAll('#title .prow').length") == 0, "the hostile profile was rejected, not listed")
    print("== a save with a harmless id is still imported")
    pg.set_input_files("#imp", files=[{"name": "ok.json", "mimeType": "application/json", "buffer": save("abc123", "Ann<b>", "alien").encode()}]); pg.wait_for_timeout(600)
    nm = pg.evaluate("[...document.querySelectorAll('#title .prow b')].map(e => e.textContent)")
    ok(len(nm) == 1 and nm[0] == "Annb", "valid save imported; < > removed from the name", nm)
    ok(pg.evaluate("document.querySelector('#title .prow img').getAttribute('src')").endswith("male_down.png"), "unknown gender falls back to a valid one")
    print("== a poisoned profile list already in localStorage")
    pg2 = page(); pg2.goto(BASE + "/index.html?menu"); pg2.wait_for_selector("#imp", state="attached")
    key = pg2.evaluate("Object.keys(localStorage)")
    pg2.evaluate("(pay) => localStorage.setItem('mv_profiles', JSON.stringify([{id: pay, name: 'x', gender: 'male'}, {id: 'good1', name: 'Gus', gender: 'male', day: 1, coins: 2}]))", PAY)
    pg2.reload(); pg2.wait_for_timeout(800)
    ok(pg2.evaluate("!window.__xss"), "no script ran from a poisoned list", pg2.evaluate("window.__xss"))
    b.close()
srv.shutdown()
print("ALL PASSED" if not fails else f"{len(fails)} FAILED: " + "; ".join(fails)); sys.exit(1 if fails else 0)
