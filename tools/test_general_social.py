"""Co-op integration test for the GENERAL (not just cinema) chat + reaction wheel:
  - In Social Hub mode (Social.active), "C" opens/closes instant chat and "I" opens/closes the reaction
    wheel from ANYWHERE in the house (Main Hall, Gaming Room) - not gated to "watching" a movie any more.
  - In Classic Farm mode, "C" still opens Cooking and "I" still opens Inventory, completely untouched -
    the new keys never fire there (Social.active stays false the whole game).
  - The reaction wheel is customizable: a player can swap which (up to 6) of CinemaCore.REACTIONS_ALL show
    on their OWN wheel, it's remembered (localStorage) across a reload, and a reaction sent from a custom
    (non-default) emoji still reaches the partner correctly, because validateReact checks the full
    REACTIONS_ALL allow-list on both ends, not just the sender's own default 6.
Run: python tools/test_general_social.py        (MAPSHOTS=<dir> to choose where screenshots go)"""
import subprocess, time, sys, os
from playwright.sync_api import sync_playwright

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = "8151"
URL = f"http://localhost:{PORT}/index.html"
FAKE = os.path.join(root, "tools", "cinema_fake_yt.js")
out = os.environ.get("MAPSHOTS", "/tmp")
res, errs = [], []


def chk(name, ok, extra=""):
    res.append(bool(ok)); print(("PASS " if ok else "FAIL ") + name, extra if not ok else "")


class P:
    def __init__(self, browser, name, gender, tag, viewport=None):
        self.tag = tag
        self.ctx = browser.new_context(viewport=viewport or {"width": 1280, "height": 720})
        self.pg = self.ctx.new_page()
        self.pg.on("pageerror", lambda e: errs.append(f"[{tag}] {e}"))
        self.pg.on("console", lambda m: errs.append(f"[{tag}] console: {m.text}") if m.type == "error" and "favicon" not in m.text else None)
        self.pg.add_init_script(path=FAKE)
        self.pg.goto(URL); self.pg.wait_for_timeout(1200)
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

    def key(self, k): self.pg.keyboard.press(k); self.wait(150)
    def shot(self, n): self.pg.screenshot(path=f"{out}/{n}.png")
    def close(self): self.ctx.close()


def connect(a, b, timeout=15000):
    offer = a.ev("Cinema.link.createInvite()")
    reply = b.ev("(c)=>Cinema.link.acceptInvite(c)", offer)
    a.ev("(c)=>Cinema.link.acceptAnswer(c)", reply)
    ok = a.until("Cinema.link.open && !!Cinema.link.peer", timeout) and b.until("Cinema.link.open && !!Cinema.link.peer", timeout)
    return ok


srv = subprocess.Popen([sys.executable, "-m", "http.server", PORT], cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
vis = "(s)=>{const e=document.querySelector(s); if(!e) return false; const r=e.getBoundingClientRect(); return getComputedStyle(e).display!=='none' && r.width>0 && r.height>0}"
try:
    with sync_playwright() as pw:
        br = pw.chromium.launch(args=["--disable-features=WebRtcHideLocalIpsWithMdns"])
        A = P(br, "Ana", "female", "A"); B = P(br, "Ben", "male", "B")
        chk("linked", connect(A, B))

        # ---------- Classic Farm mode: "C"/"I" are completely untouched ----------
        chk("Social.active is false by default (Classic Farm mode)", A.ev("typeof Social==='undefined' || !Social.active"))
        A.key("c")
        chk("in Classic Farm mode, C still opens Cooking", A.ev("game.uiMode") == "cook")
        A.key("c")
        chk("...and closes it", A.ev("game.uiMode") is None)
        A.key("i")
        chk("in Classic Farm mode, I still opens Inventory, not the reaction wheel", A.ev("game.uiMode") == "inventory"
            and not A.ev(f"({vis})('#cin-react-pop')"))
        A.key("i")
        chk("...and closes it", A.ev("game.uiMode") is None)
        chk("reaction button stays hidden in Classic Farm mode even though linked", not A.ev(f"({vis})('#cin-react-btn')"))

        # ---------- Social Hub: both players enter, "C" and "I" work from the Main Hall (not watching anything) ----------
        A.ev("Social.enterHub(game)"); B.ev("Social.enterHub(game)")
        A.wait(300); B.wait(300)
        chk("both players are in the Social Hub, standing in the Main Hall", A.ev("Social.active") and B.ev("Social.active")
            and A.ev("!!(game.inside && game.inside.isMainHall)") and B.ev("!!(game.inside && game.inside.isMainHall)"))
        chk("not sitting, panel closed, not fullscreen - genuinely just standing around", not A.ev("game.sitting") and not A.ev("Cinema.ui.cinOpen") and not A.ev("Cinema.ui._fsOn"))

        chk("reaction button appears on its own in the Social Hub, just from being linked", A.until(f"({vis})('#cin-react-btn')"))
        A.key("i")
        chk("I opens the reaction wheel in the Social Hub (not Inventory)", A.ev(f"({vis})('#cin-react-pop')") and A.ev("game.uiMode") is None)
        A.key("i")
        chk("I closes it again", not A.ev("document.getElementById('cin-react-pop').classList.contains('show')"))

        A.key("c")
        chk("C opens instant chat in the Social Hub, standing in the Main Hall (not watching anything)",
            not A.ev("document.getElementById('cin-chat').hidden") and A.ev("game.uiMode") is None)
        A.ev("(()=>{const i=document.getElementById('cin-chat-input'); i.value='hey from the hall'; document.getElementById('cin-chat-form').requestSubmit();})()")
        chk("partner receives the chat message while just standing in the hall (no cinema, no sofa)",
            B.until("document.getElementById('cin-chat-list').textContent.includes('hey from the hall')"))
        A.ev("document.activeElement && document.activeElement.blur()")
        A.key("c")
        chk("C closes chat again", A.ev("document.getElementById('cin-chat').hidden"))

        # walk to the Gaming Room (arcade) and confirm it still works there too, not just the Main Hall
        A.ev("game.enterGaming()"); A.wait(700)
        chk("moved to the Gaming Room", A.ev("game.inside === game.gamingRoom"))
        A.key("i")
        chk("reaction wheel also opens in the Gaming Room", A.ev(f"({vis})('#cin-react-pop')"))
        A.pg.click("#cin-react-pop button:not(.cin-react-edit-btn)")
        chk("sending a reaction from the Gaming Room shows it locally", A.until("document.querySelectorAll('.cin-react-pop-up').length>0"))
        chk("...and the partner (still in the Main Hall) sees it too", B.until("document.querySelectorAll('.cin-react-pop-up').length>0"))
        A.wait(1900)
        A.ev("game.leaveGaming()"); A.wait(500)

        # ---------- customizing the reaction wheel ----------
        chk("customize (pencil) button is the last button in the wheel", A.ev("""(()=>{
          const btns=[...document.querySelectorAll('#cin-react-pop button')]; const last=btns[btns.length-1];
          return last.classList.contains('cin-react-edit-btn');
        })()"""))
        chk("customize grid starts hidden", not A.ev(f"({vis})('#cin-react-edit')"))
        A.pg.click("#cin-react-btn"); A.wait(150)
        A.pg.click("#cin-react-pop button.cin-react-edit-btn")
        chk("clicking it opens the full-palette customize grid", A.until(f"({vis})('#cin-react-edit')"))
        all_reacts = A.ev("CinemaCore.REACTIONS_ALL")
        chk("the grid offers the full curated palette (bigger than the default 6)", len(all_reacts) > 6)
        chk("the default wheel already starts at the 6-slot cap", len(A.ev("Cinema.ui._myReacts")) == 6)
        fresh = next(e for e in all_reacts if e not in A.ev("Cinema.ui._myReacts"))
        # the default wheel is already full (6/6), so a brand new emoji can't be added until a slot opens up -
        # remove one of the existing 6 first, THEN pick the fresh one.
        removed = A.ev("Cinema.ui._myReacts[0]")
        A.ev("(e)=>{ [...document.querySelectorAll('#cin-react-edit-grid button')].find(b=>b.textContent===e).click(); }", removed)
        chk("tapping an already-picked emoji removes it, freeing a slot", removed not in A.ev("Cinema.ui._myReacts")
            and len(A.ev("Cinema.ui._myReacts")) == 5)
        A.ev("(e)=>{ [...document.querySelectorAll('#cin-react-edit-grid button')].find(b=>b.textContent===e).click(); }", fresh)
        chk("picking a new emoji then fills that slot", fresh in A.ev("Cinema.ui._myReacts") and len(A.ev("Cinema.ui._myReacts")) == 6)
        chk("...and it now shows up as a real button in the wheel itself", A.ev(f"[...document.querySelectorAll('#cin-react-pop button')].some(b=>b.textContent==='{fresh}')"))
        over_cap = next(e for e in all_reacts if e not in A.ev("Cinema.ui._myReacts"))
        A.ev("(e)=>{ [...document.querySelectorAll('#cin-react-edit-grid button')].find(b=>b.textContent===e).click(); }", over_cap)
        chk("picking a 7th emoji while already at the cap is a no-op, not a crash", over_cap not in A.ev("Cinema.ui._myReacts")
            and len(A.ev("Cinema.ui._myReacts")) == 6)

        # sending a NON-default (customized) reaction still reaches the partner - proves validateReact checks
        # the full REACTIONS_ALL allow-list, not just the sender's default 6. Done BEFORE the reload below,
        # since a reload tears down and re-creates Cinema.link (a fresh, disconnected link) on that page.
        B.ev("document.querySelectorAll('.cin-react-pop-up').forEach(n=>n.remove())")   # clear any earlier floaters so the next check only matches this new one
        custom_emoji = fresh
        ok_send = A.ev("(e)=>{ Cinema.link.send('react', {e, ts: Date.now()}); return true; }", custom_emoji)
        chk("sending a customized (non-default) reaction is accepted by validateReact and reaches the partner",
            ok_send and B.until("document.querySelectorAll('.cin-react-pop-up').length>0"))
        chk("a value that is NOT in REACTIONS_ALL at all is still rejected even after customizing", A.ev("""(()=>{
          const before=document.querySelectorAll('.cin-react-pop-up').length;
          Cinema.onReact({e:'💣', ts:Date.now()});
          return document.querySelectorAll('.cin-react-pop-up').length===before;
        })()"""))

        # persistence: the customized wheel survives a reload (link connectivity is irrelevant to this check,
        # which is exactly why it's done last, after the live cross-browser send above)
        saved = A.ev("Cinema.ui._myReacts")
        A.pg.reload(); A.wait(1200)
        A.ev("(a)=>{ Cinema.ensure(game); Cinema.self.name=a[0]; Cinema.self.gender=a[1]; }", ["Ana", "female"])
        reloaded = A.ev("Cinema.ui._myReacts")
        chk("the customized wheel is remembered after a reload (localStorage)", sorted(reloaded) == sorted(saved), f"{reloaded} vs {saved}")

        br.close()
finally:
    srv.terminate()

chk("no uncaught page errors / console errors", not errs, "\n".join(errs[:8]))
print(sum(res), "/", len(res)); sys.exit(0 if all(res) else 1)
