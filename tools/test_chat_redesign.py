"""Co-op cinema integration test: TWO real browser contexts joined by a REAL WebRTC data channel, covering the
chat/controls redesign — fullscreen control auto-hide, "C" opening/closing chat only while watching (and never
stealing Cooking's "C" elsewhere), the compact-then-expanded chat panel, its bottom-left floating white style,
the chat-bar emoji picker, and the quick-reaction wheel (and that it's a strict allow-list over the wire).
Run: python tools/test_chat_redesign.py        (MAPSHOTS=<dir> to choose where screenshots go)"""
import subprocess, time, sys, os
from playwright.sync_api import sync_playwright

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = "8139"
URL = f"http://localhost:{PORT}/index.html"
FAKE = os.path.join(root, "tools", "cinema_fake_yt.js")
out = os.environ.get("MAPSHOTS", "/tmp")
res, errs = [], []


def chk(name, ok, extra=""):
    res.append(bool(ok)); print(("PASS " if ok else "FAIL ") + name, extra if not ok else "")


class P:
    """One player: a browser context + page running the game."""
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

    def go_cinema(self):
        self.ev("game.enterHome()"); self.wait(800); self.ev("game.enterCinema()"); self.wait(800)
        return self.ev("!!(game.inside && game.inside.isCinema)")

    def at(self, act, slot=None):
        self.ev("""(a)=>{ const g=game, s=g.inside.spots.find(s=>s.act===a[0] && (a[1]==null || s.slot===a[1])), p=g.player;
          p.x += s.cx - p.cx; p.y += s.cy - p.cy; }""", [act, slot]); self.wait(150)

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
        A.go_cinema(); B.go_cinema()
        chk("linked", connect(A, B))

        # ---------- "C": cooking everywhere else, chat only while watching ----------
        chk("baseline: not sitting, panel closed, not fullscreen", not A.ev("game.sitting") and not A.ev("Cinema.ui.cinOpen") and not A.ev("Cinema.ui._fsOn"))
        A.key("c")
        chk("away from the TV, C still opens Cooking exactly as before", A.ev("game.uiMode") == "cook")
        A.key("c")
        chk("...and closes it again", A.ev("game.uiMode") is None)
        A.at("sit", 0); A.key("e")
        chk("sitting on the cinema sofa (not the panel, not fullscreen)", A.ev("!!game.sitting") and not A.ev("Cinema.ui.cinOpen"))
        A.key("c")
        chk("C opens chat while sitting/watching, and does NOT open Cooking", not A.ev("document.getElementById('cin-chat').hidden") and A.ev("game.uiMode") is None)
        # opening chat focuses its input, and — same as every other shortcut in this file — "C" must NOT
        # fire while you're typing (you need to be able to type the actual letter "c" into a message).
        A.ev("document.activeElement && document.activeElement.blur()")
        A.key("c")
        chk("C closes chat again once it isn't focused in a text box", A.ev("document.getElementById('cin-chat').hidden"))
        A.ev("game.standCinema()")

        # ---------- compact -> expanded chat, with history preserved across reopen ----------
        chk("no messages exchanged yet this session", A.ev("Cinema.ui.chatMsgs.length") == 0)
        A.pg.click("#chat-fab")
        compact_check = A.ev(f"""(()=>{{
          const chat=document.getElementById('cin-chat');
          if (chat.hidden) return 'chat is hidden';
          if (!chat.classList.contains('compact')) return 'not compact';
          const list=document.getElementById('cin-chat-list');
          if (getComputedStyle(list).display!=='none') return 'list visible';
          const r=chat.getBoundingClientRect();
          if (r.left>60) return 'not left:'+r.left;
          if (innerHeight-r.bottom>60) return 'not bottom:'+r.bottom;
          const bg=getComputedStyle(chat).backgroundColor, m=bg.match(/rgba?\\(([^)]+)\\)/);
          if (!m) return 'no bg:'+bg;
          const parts=m[1].split(',').map(Number);
          if (!(parts[0]>200 && parts[1]>200 && parts[2]>200)) return 'not white:'+bg;
          if (!(parts[3]!==undefined && parts[3]<0.9)) return 'not translucent:'+bg;
          return true;
        }})()""")
        chk("opens compact: input + Send only, no history area, bottom-left, white & translucent", compact_check is True, str(compact_check))
        A.ev("(()=>{const i=document.getElementById('cin-chat-input'); i.value='first message'; document.getElementById('cin-chat-form').requestSubmit();})()")
        chk("sending the first message expands the panel (history now visible)", not A.ev("document.getElementById('cin-chat').classList.contains('compact')")
            and A.ev("getComputedStyle(document.getElementById('cin-chat-list')).display") != "none"
            and "first message" in A.ev("document.getElementById('cin-chat-list').textContent"))
        A.pg.click("#chat-fab"); A.wait(150); A.pg.click("#chat-fab"); A.wait(150)
        chk("closing and reopening chat keeps it expanded (history persists)", not A.ev("document.getElementById('cin-chat').classList.contains('compact')")
            and "first message" in A.ev("document.getElementById('cin-chat-list').textContent"))
        A.shot("chat_redesign_expanded")

        # ---------- chat-bar emoji button ----------
        chk("emoji popover starts hidden", A.ev("document.getElementById('cin-chat-emoji-pop').hidden"))
        A.pg.click("#cin-chat-emoji")
        chk("clicking the emoji button opens the picker", not A.ev("document.getElementById('cin-chat-emoji-pop').hidden"))
        before_v = A.ev("document.getElementById('cin-chat-input').value")
        A.ev("document.querySelector('#cin-chat-emoji-pop button').click()")
        emoji0 = A.ev("document.querySelector('#cin-chat-emoji-pop button').textContent")
        chk("picking an emoji inserts it into the message box", A.ev("document.getElementById('cin-chat-input').value") == before_v + emoji0)
        chk("the picker stays open for picking more than one emoji", not A.ev("document.getElementById('cin-chat-emoji-pop').hidden"))
        A.pg.mouse.click(900, 80)  # a point on the page well outside the whole chat box
        chk("clicking outside the chat box closes the emoji picker", A.ev("document.getElementById('cin-chat-emoji-pop').hidden"))
        A.ev("document.getElementById('cin-chat-input').value=''")
        A.key("Escape")  # closes chat

        # ---------- quick-reaction wheel: hidden unless watching, strict allow-list over the wire ----------
        chk("reaction button hidden while linked but not watching", not A.ev(f"({vis})('#cin-react-btn')"))
        A.at("sit", 0); A.key("e")
        chk("reaction button shows up once watching (sitting)", A.until(f"({vis})('#cin-react-btn')"))
        A.pg.click("#cin-react-btn")
        chk("click reveals the reaction wheel", A.ev(f"({vis})('#cin-react-pop')"))
        # the trailing "customize" (✏️) button is excluded here — it's not a reaction, see test_general_social.py
        # for coverage of the customizable-wheel feature it opens.
        emojis = A.ev("[...document.querySelectorAll('#cin-react-pop button:not(.cin-react-edit-btn)')].map(b=>b.textContent)")
        chk("wheel offers the player's own (default) reaction set", emojis == A.ev("CinemaCore.REACTIONS"), str(emojis))
        B.at("sit", 0); B.key("e")
        A.pg.click("#cin-react-pop button")
        chk("sending closes the wheel and shows the reaction locally", A.ev("document.getElementById('cin-react-pop').classList.contains('show')") is False
            and A.until("document.querySelectorAll('.cin-react-pop-up').length>0"))
        chk("your partner sees the same reaction over the real data channel", B.until("document.querySelectorAll('.cin-react-pop-up').length>0"))
        chk("a forged, non-whitelisted reaction from a peer is silently dropped", A.ev("""(()=>{
          const before=document.querySelectorAll('.cin-react-pop-up').length;
          Cinema.onReact({e:'💣', ts:Date.now()});
          return document.querySelectorAll('.cin-react-pop-up').length===before;
        })()"""))
        A.wait(1900)  # let the floating reactions finish their own animation + removal
        chk("reactions remove themselves after they float away", A.ev("document.querySelectorAll('.cin-react-pop-up').length") == 0)
        A.ev("game.standCinema()"); B.ev("game.standCinema()")

        # ---------- fullscreen control auto-hide (3 s idle, any mouse movement reveals again) ----------
        A.at("sit", 0); A.key("e"); A.pg.click("#chat-fab") if not A.ev("document.getElementById('cin-chat').hidden") else None
        A.ev("Cinema.ui.open()")
        fsEnabled = A.ev("!!(document.fullscreenEnabled || document.webkitFullscreenEnabled)")
        if fsEnabled:
            A.pg.click("#cin-fs"); A.wait(300)
            realFs = A.ev("Cinema.ui._isFullscreen()")
        else:
            realFs = False
        if not realFs:
            A.ev("Cinema.ui._fsOn=true; Cinema.ui.stage.classList.add('cin-fs'); Cinema.ui._armIdle();")
        A.wait(3700)
        chk("after 3s with no mouse movement in fullscreen, the control panel (and reaction button) fade out",
            A.ev("Cinema.ui.stage.classList.contains('cin-ctrls-idle')")
            and A.ev("parseFloat(getComputedStyle(document.getElementById('cin-panel')).opacity)") < 0.1)
        A.ev("document.getElementById('cin-stage').dispatchEvent(new MouseEvent('mousemove', {bubbles:true}))")
        A.wait(350)
        chk("moving the mouse brings the panel straight back", not A.ev("Cinema.ui.stage.classList.contains('cin-ctrls-idle')")
            and A.ev("parseFloat(getComputedStyle(document.getElementById('cin-panel')).opacity)") > 0.9)
        A.ev("""(()=>{const seek=document.getElementById('cin-seek'); seek.dispatchEvent(new Event('pointerdown'));})()""")
        A.wait(3700)
        chk("idle-hide never fires while dragging the seek bar", not A.ev("Cinema.ui.stage.classList.contains('cin-ctrls-idle')"))
        A.ev("Cinema.ui.dragging=false; Cinema.ui._armIdle();")
        if realFs:
            A.pg.click("#cin-fs-exit") if A.ev(f"({vis})('#cin-fs-exit')") else A.ev("Cinema.ui._exitFullscreen()")
        else:
            A.ev("Cinema.ui._fsOn=false; Cinema.ui.stage.classList.remove('cin-fs','cin-ctrls-idle');")
        A.ev("Cinema.ui.close()"); A.ev("game.standCinema()")

        br.close()
finally:
    srv.terminate()

chk("no uncaught page errors / console errors", not errs, "\n".join(errs[:8]))
print(sum(res), "/", len(res)); sys.exit(0 if all(res) else 1)
