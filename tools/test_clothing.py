import asyncio
from playwright.async_api import async_playwright
RES = []
def check(n, c, i=""): RES.append(c); print(("PASS " if c else "FAIL ") + n, i)

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        pg = await b.new_page(viewport={"width": 1280, "height": 800})
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
        await pg.goto("http://localhost:8123/index.html")
        await pg.wait_for_timeout(1500)
        q = lambda s: pg.evaluate(s)

        check("OUTFITS registry has both outfits", await q(
            "()=>OUTFITS.overalls_m.gender==='male' && OUTFITS.sundress_f.gender==='female' && OUTFITS.overalls_m.price===120"))

        # go to South Crossing, stand at the clothing shop door
        await q("()=>{game.enterPage('0,1'); const c=game.objects.find(o=>o.role==='clothing'); window.CS=c; game.player.x=c.doorX-15; game.player.y=c.baseY+25; game.beginPage(); game.camera.follow(game.player,game.world,0,true); game.coins=500;}")
        await pg.wait_for_timeout(600)
        check("clothing shop building exists with role clothing", await q("()=>!!CS && CS.label==='Thimble & Thread'"))
        await pg.screenshot(path="shots/c1_shop_building.png")

        await pg.keyboard.press("e")
        await pg.wait_for_timeout(400)
        check("E opens the clothing shop panel", await q("()=>game.uiMode==='clothing' && !document.getElementById('clothing-box').hidden"))
        await pg.screenshot(path="shots/c2_shop_panel.png")

        rows = await q("()=>[...document.querySelectorAll('#clothing-list .cloth-row')].map(r=>r.innerText.replace(/\\n/g,' | '))")
        print(rows)
        gender = await q("()=>CONFIG.PLAYER_CHARACTER")
        check("shop lists exactly this profile's own-gender outfit", len(rows) == 1, rows)

        r = await q("()=>{const g=game; g.coins=500; const c0=g.coins; const oid=Object.values(OUTFITS).find(o=>o.gender===CONFIG.PLAYER_CHARACTER).id; g.buyOutfit(oid); return [c0-g.coins, !!g.clothing[oid], oid]}")
        print(r)
        check("buying charges the price and grants ownership", r[0] == 120 and r[1] is True, r)
        oid = r[2]

        r2 = await q(f"()=>{{const g=game; const c0=g.coins; g.buyOutfit('{oid}'); return [c0-g.coins, Object.keys(g.clothing).filter(k=>k==='{oid}').length]}}")
        check("buying an already-owned outfit charges nothing and doesn't duplicate", r2 == [0, 1], r2)

        r3 = await q(f"()=>{{const g=game; g.coins=0; const owned0=!!g.clothing['sundress_f']||!!g.clothing['overalls_m']; const before=JSON.stringify(g.clothing); const otherId=CONFIG.PLAYER_CHARACTER==='male'?'overalls_m':'overalls_m'; return [g.coins]}}")
        r3b = await q("""()=>{const g=game; const before=JSON.stringify(g.clothing); g.coins=5;
          const oid=Object.values(OUTFITS).find(o=>o.gender===CONFIG.PLAYER_CHARACTER).id;
          // force as if a *different*, unowned outfit existed at a price higher than coins -> simulate via temp fake id check using buyOutfit guard logic (price>coins)
          const fake='__not_enough__'; OUTFITS[fake]={id:fake,gender:CONFIG.PLAYER_CHARACTER,label:'Test',price:999,thumb:''};
          g.buyOutfit(fake); const after=JSON.stringify(g.clothing); delete OUTFITS[fake];
          return [before===after, g.coins]}""")
        check("insufficient coins: no purchase, no deduction", r3b[0] is True and r3b[1] == 5, r3b)

        await q("()=>{game.closeAllPanels()}")

        # Wardrobe: go home, open wardrobe, equip / switch back to default
        await q("()=>{game.enterHome();}")
        for _ in range(20):
            await pg.wait_for_timeout(100)
            if await q("()=>!!(game.inside && !game.fade)"):
                break
        wd = await q("()=>{const r=game.homeRoom.spots.find(s=>s.act==='wardrobe'); const p=game.player; p.x=r.cx-p.w/2; p.y=r.cy-p.h-10; return !!r}")
        check("wardrobe furniture spot exists in the house", wd)
        await pg.keyboard.press("e")
        await pg.wait_for_timeout(300)
        check("E at the wardrobe opens the wardrobe panel", await q("()=>game.uiMode==='wardrobe' && !document.getElementById('wardrobe-box').hidden"))
        await pg.screenshot(path="shots/c3_wardrobe.png")

        rows2 = await q("()=>[...document.querySelectorAll('#wardrobe-list .cloth-row')].map(r=>r.innerText.replace(/\\n/g,' | '))")
        print(rows2)
        check("wardrobe lists Default + the one owned outfit", len(rows2) == 2, rows2)

        r4 = await q(f"()=>{{game.equipOutfit('{oid}'); return game.player.outfit}}")
        check("equipping an owned outfit sets player.outfit", r4 == oid, r4)
        await pg.screenshot(path="shots/c4_equipped_wardrobe.png")

        r5 = await q("()=>{game.equipOutfit(null); return game.player.outfit}")
        check("equipping default clears player.outfit", r5 is None, r5)

        r6 = await q(f"()=>{{game.equipOutfit('{oid}'); return game.player.outfit}}")
        check("re-equip for visual check", r6 == oid)
        await q("()=>{game.closeAllPanels()}")
        await pg.wait_for_timeout(300)
        await pg.screenshot(path="shots/c5_outfit_in_world.png")

        r7 = await q("()=>{const bad=OUTFITS.sundress_f && OUTFITS.sundress_f.gender!==CONFIG.PLAYER_CHARACTER ? 'sundress_f' : 'overalls_m'; game.equipOutfit(bad); return game.player.outfit}")
        check("equipping the OTHER gender's outfit is rejected (stays as-is)", r7 == oid, r7)

        # Save / load round-trip
        await q("()=>{game.saveGame(true)}")
        r8 = await q(f"()=>{{const d=JSON.parse(localStorage.getItem(CONFIG.SAVE_KEY)); return [d.outfit==='{oid}', !!d.clothing && !!d.clothing['{oid}']]}}")
        check("save data includes equipped outfit + ownership", r8 == [True, True], r8)

        r9 = await q("""()=>{const g=game; g.clothing={}; g.player.outfit=null; g.readSave();
          return [g.player.outfit, Object.keys(g.clothing)]}""")
        # readSave sets this.equippedOutfit, not player.outfit directly (that's applied at construction time) - simulate the real path:
        r9b = await q(f"()=>{{const save=game.readSave(); return [save.outfit, Object.keys(game.clothing)]}}")
        check("readSave restores clothing ownership from storage", r9b[0] == oid and oid in r9b[1], r9b)

        # Default is always available even with empty ownership
        r10 = await q("()=>{const g=game; const prevClothing=g.clothing; g.clothing={}; g.player.outfit=null; g.openWardrobeUI(); const rows=[...document.querySelectorAll('#wardrobe-list .cloth-row')].length; g.clothing=prevClothing; g.player.outfit=null; return rows}")
        check("default outfit still selectable with zero ownership", r10 == 1, r10)

        # networking: validatePos sanitizes the outfit id (identifier-only sync, never art)
        r11 = await q("""()=>{
          const good = CinemaCore.validatePos({w:'home', x:10, y:10, d:'down', mv:false, st:-1, g:'male', nm:'A', ot:'overalls_m'});
          const bad1 = CinemaCore.validatePos({w:'home', x:10, y:10, d:'down', mv:false, st:-1, g:'male', nm:'A', ot:'<script>'});
          const bad2 = CinemaCore.validatePos({w:'home', x:10, y:10, d:'down', mv:false, st:-1, g:'male', nm:'A', ot:123});
          const none = CinemaCore.validatePos({w:'home', x:10, y:10, d:'down', mv:false, st:-1, g:'male', nm:'A'});
          return [good.ot, bad1.ot, bad2.ot, none.ot];
        }""")
        check("validatePos passes a clean outfit id through and rejects/nulls anything else", r11 == ["overalls_m", None, None, None], r11)

        check("no console/page errors through the whole clothing flow", len(errs) == 0, errs[:5])

        await b.close()
    print(f"\n{sum(RES)}/{len(RES)} passed")
    return all(RES)

if __name__ == "__main__":
    ok = asyncio.run(main())
    raise SystemExit(0 if ok else 1)
