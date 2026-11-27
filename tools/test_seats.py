"""Seats + treadmill clean-up.  python3 tools/test_seats.py   (serves the repo itself)"""
import http.server, os, socketserver, sys, threading
from playwright.sync_api import sync_playwright
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
class H(http.server.SimpleHTTPRequestHandler):
    def __init__(s, *a, **k): super().__init__(*a, directory=ROOT, **k)
    def log_message(s, *a): pass
srv = socketserver.ThreadingTCPServer(("127.0.0.1", 0), H); srv.daemon_threads = True; threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f"http://127.0.0.1:{srv.server_address[1]}/index.html"
fails = []
def ok(c, m, x=""):
    print(("  PASS  " if c else "  FAIL  ") + m + (f"  [{x}]" if x != "" else ""))
    if not c: fails.append(m)
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={"width": 1280, "height": 720}); errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(URL); pg.wait_for_function("typeof game!=='undefined' && game.player", timeout=20000); pg.wait_for_timeout(600)
    ev = pg.evaluate
    ev("game.enterHome()"); pg.wait_for_function("game.inside && !game.fade", timeout=8000) if False else pg.wait_for_timeout(1500)
    print("== Main Hall")
    n = ev("game.inside.seats.length"); ok(n == 7, "7 seats: 2 armchairs, 2 sofa places, piano stool, 2 dining chairs", n)
    # walk up to every seat for real: stand just below the furniture, press E
    def sit_via_spot(i):
        ev(f"(()=>{{const g=game,s=g.inside.spots.find(o=>o.act==='sit'&&o.slot=={i}),p=g.player; g.seated=null; p.x=s.cx-p.w/2; p.y=s.cy-p.h/2; g.nearestIn=null;}})()")
        pg.wait_for_timeout(250)
        hint = ev("document.querySelector('#hint, .hint, [id*=hint]') ? document.querySelector('#hint, .hint, [id*=hint]').textContent : ''")
        pg.keyboard.press("e"); pg.wait_for_timeout(250)
        return ev("!!game.seated && game.seated.i"), hint
    res = [sit_via_spot(i) for i in range(n)]
    ok(all(r[0] == i for i, r in enumerate(res)), "pressing E next to each seat sits you in that seat", [r[0] for r in res])
    ok(all("Sit down" in r[1] for r in res), "the prompt says 'Press E — Sit down'", res[0][1])
    ev("game.seated=null; game.sitHall(2)"); pg.wait_for_timeout(300)
    ok(ev("game.seated && game.seated.i") == 2 and ev("game.player.dirKey") == "down", "seated, facing the room")
    x0 = ev("game.player.x"); pg.keyboard.press("e"); pg.wait_for_timeout(200)
    ok(ev("game.seated && game.seated.i") == 2 and ev("game.player.x") == x0, "E while seated does nothing odd; you stay put")
    pg.keyboard.down("a"); pg.wait_for_timeout(250); pg.keyboard.up("a")
    ok(ev("game.seated") is None, "moving stands you up")
    ok(not ev("game.inside.solids.some(s=>game.player.overlaps(s))"), "...and you are not stuck inside furniture", ev("[game.player.x,game.player.y]"))
    ev("game.sitHall(3)"); pg.wait_for_timeout(200); pg.keyboard.press("Escape"); pg.wait_for_timeout(200)
    ok(ev("game.seated") is None, "Esc stands you up too")
    ev("game.sitHall(0)"); pg.wait_for_timeout(200)
    ev("game.sitHall(1)"); ok(ev("game.seated.i") == 0, "cannot sit in a second seat while seated")
    ev("game.leaveHome && 0"); 
    print("== Gaming Room")
    ev("game.standHall(); game.enterGaming()"); pg.wait_for_timeout(2000)
    n = ev("game.inside.seats.length"); ok(ev("game.inside.isGaming") and n == 5, "5 seats: gaming chair, 2 bean bags, 2 sofa places", n)
    res = [sit_via_spot(i) for i in range(n)]
    ok(all(r[0] == i for i, r in enumerate(res)), "E sits you in each gaming-room seat", [r[0] for r in res])
    print("== treadmills")
    ok(not ev("game.inside.items ? 0 : 0") and "purifier" not in open(os.path.join(ROOT, "hall.js")).read().split("const GAME")[1].split("spots:")[0], "the non-working treadmill (purifier sprite) is gone from the Gaming Room")
    ev("game.seated=null"); ok(ev("!!game.inside.treadmill") and ev("game.inside.spots.filter(s=>s.act==='treadmill').length") == 1, "exactly one treadmill spot remains, and it is the working one")
    ev("(()=>{const g=game,s=g.inside.spots.find(o=>o.act==='treadmill'),p=g.player; p.x=s.cx-p.w/2; p.y=s.cy-p.h/2;})()"); pg.wait_for_timeout(250)
    pg.keyboard.press("e"); pg.wait_for_timeout(500)
    ok(ev("!!game.tm"), "the remaining treadmill still works (E gets on it)")
    ev("game.tm=null")
    print("== leaving clears the seat")
    ev("game.sitHall(0)"); ok(ev("!!game.seated"), "seated in the gaming room")
    ev("game.leaveGaming()"); pg.wait_for_timeout(2500)
    ok(ev("game.seated") is None and ev("game.inside===game.homeRoom"), "going back to the hall stands you up")
    print("== layering fix: furniture can now draw in front of the player")
    ev("(()=>{const r=game.inside; game.player.x=r.seats[2].cx; game.player.y=r.seats[2].bottom*3-120;})()"); pg.wait_for_timeout(300)
    ok(ev("game.inside.things.every(t=>t.y>=0) && game.inside.things.some(t=>t.y>300)"), "furniture sort keys are in screen pixels like the player's")
    print("== solid objects, and the farmer passes IN FRONT of / BEHIND them")
    ev("game.enterHome && 0")
    def region(name):  # screen rect (CSS px) of an item's sprite
        return ev("""(n)=>{const r=game.inside,d=r.def.items.find(i=>i.n===n),m=(HALL_ART.static[n]||HALL_ART.anim[n]),c=game.homeCam(),z=game.hZoom,y=d.y!=null?d.y:d.bottom-m.h;
          return {x:(d.x*3-c.x)*z,y:(y*3-c.y)*z,w:m.w*3*z,h:m.h*3*z,bottom:y+m.h,col:d.col,left:d.x,top:y}}""", name)
    import io
    from PIL import Image
    def shot(box): return Image.open(io.BytesIO(pg.screenshot(clip=box))).convert("RGB")
    def diff_px(a, b, mask=None):
        da, db = a.load(), b.load(); n = 0
        for x in range(a.width):
            for y in range(a.height):
                if sum(abs(i - j) for i, j in zip(da[x, y], db[x, y])) > 40 and (mask is None or mask(x, y)): n += 1
        return n
    def opaque(n, R):   # True where the item\'s own sprite pixel is opaque (screen px relative to the clip box)
        im = Image.open(os.path.join(ROOT, "assets", "hall", (("a_" if n in ("tv_news",) else "") + n + ".png"))).convert("RGBA"); fw = im.width if n not in ("bike_blue",) else im.width
        z = R["w"] / im.width
        return lambda x, y: (lambda sx, sy: 0 <= sx < im.width and 0 <= sy < im.height and im.getpixel((sx, sy))[3] > 200)(int(x / z), int(y / z))
    for room_name, items in (("hall", ["sofa_teal", "armchair_a", "piano", "bookshelf", "dining_table"]), ("gaming", ["sofa_navy", "pool_table", "ping_pong", "foosball", "bike_blue", "desk_gaming"])):
        if room_name == "gaming": ev("game.standHall(); game.enterGaming()"); pg.wait_for_timeout(2000)
        for n in items:
            ev("game.seated=null")
            ev("(n)=>{const r=game.inside,d=r.def.items.find(i=>i.n===n),m=(HALL_ART.static[n]||HALL_ART.anim[n]),y=d.y!=null?d.y:d.bottom-m.h,c=d.col||[0,0,m.w,m.h],p=game.player; p.x=(d.x+c[0]+c[2]/2)*3-p.w/2; p.y=(y+c[1])*3-p.h-3; game.homeCam().follow(p,r.world,0,true);}", n)
            pg.wait_for_timeout(300); R = region(n)
            ok(not ev("game.inside.solids.some(s=>game.player.overlaps(s))"), f"{room_name}: {n}: farmer standing behind it is not inside it")
            box = {"x": max(0, R["x"]), "y": max(0, R["y"]), "width": min(R["w"], 1200), "height": R["h"] * 0.5}
            with_p = shot(box); ev("(()=>{const p=game.player; p.__d=p.draw; p.draw=()=>{};})()"); pg.wait_for_timeout(100); without = shot(box); ev("(()=>{const p=game.player; p.draw=p.__d; delete p.__d;})()")
            # where the sprite is solid, the picture must be the same with or without the farmer standing behind it (he may show only where the sprite is see-through)
            ok(diff_px(with_p, without, opaque(n, R)) < 30, f"{room_name}: {n}: the farmer behind it is hidden by it (drawn behind)", diff_px(with_p, without, opaque(n, R)))
    for n in ("sofa_navy", "pool_table", "bike_blue"):   # walking at it from the front: blocked
        ev("(n)=>{const r=game.inside,d=r.def.items.find(i=>i.n===n),m=(HALL_ART.static[n]||HALL_ART.anim[n]),c=d.col||[0,0,m.w,m.h],y=d.y!=null?d.y:d.bottom-m.h,p=game.player; p.x=(d.x+c[0]+c[2]/2)*3-p.w/2; p.y=(y+c[1]+c[3])*3+6; game.homeCam().follow(p,r.world,0,true);}", n)
        pg.keyboard.down("w"); pg.wait_for_timeout(900); pg.keyboard.up("w")
        ok(not ev("game.inside.solids.some(s=>game.player.overlaps(s))"), f"gaming: walking up into the {n} is blocked")
    ok(not errs, "no JavaScript errors", errs[:2])
    b.close()
srv.shutdown(); print("ALL PASSED" if not fails else f"{len(fails)} FAILED: " + "; ".join(fails)); sys.exit(1 if fails else 0)
