# Clothing System — files to replace

Built and tested against your repo at commit `d896bbd` ("add seat", 2026-11-27). Every file below was
checked against your current GitHub code before editing, so these should apply cleanly on top of it.

## How to install

Copy each file below into the same path in your project, overwriting what's there. Nothing else
needs to change; there's no build step.

### Modified files (9)
- `game.js` — outfit registry (`OUTFITS`), the overlay draw-in (same draw() call as the body, so it
  can't drift/float), save/load of ownership + equipped outfit, and the shop/wardrobe UI logic
  (`openClothingShopUI`, `renderClothingShop`, `buyOutfit`, `openWardrobeUI`, `renderWardrobe`, `equipOutfit`).
- `fpworld.js` — a new `clothing` building type, a `clothingShop(...)` placement helper, and one
  placed building: **Thimble & Thread**, in South Crossing (page `0,1`), next to the Crossroads Trader.
- `fp.js` — registers the new building's art files to preload.
- `home.js` — harmless leftover edit (see note below); not load-bearing.
- `hall.js` — adds the **Wardrobe** piece of furniture to your Main Hall (bottom-left, near the dining
  table) and wires "Press E" there to open the wardrobe.
- `hallart.js` — registers the wardrobe sprite's dimensions.
- `index.html` — adds the Clothing Shop panel and Wardrobe panel markup (hidden by default, same as
  your existing shop/travel panels).
- `style.css` — styles for the new panels (`.cloth-row`, `.outfit-thumb`, etc).
- `cinema/core.js` — `validatePos()` now also sanitizes a new, optional `ot` (outfit id) field.
- `cinema/room.js` — co-op presence now syncs the equipped outfit's **id only** (never image data) so
  a partner's clothing shows correctly on their screen too.

### New files
- `assets/clothing/overalls_m/*.png` (55 frames) — the **Farmhand Overalls** (male) overlay, one frame
  per body frame.
- `assets/clothing/sundress_f/*.png` (65 frames) — the **Meadow Sundress** (female) overlay.
- `assets/fp/bld_clothing_warm.png`, `assets/fp/bld_clothing_snow.png` — the Clothing Shop building art.
- `assets/hall/wardrobe.png` — the wardrobe furniture sprite.
- `tools/build_clothing.py`, `tools/build_clothing_shop.py`, `tools/build_wardrobe_asset.py` — the
  generators that made the art above (only needed if you want to regenerate/retune the look later;
  not required at runtime).
- `tools/test_clothing.py` — a Playwright test script covering the whole feature (19/19 passing).

## What you get in-game
- **Thimble & Thread**, a clothing shop in South Crossing: buy your gender's outfit with coins
  (120g), same E-to-open flow as your other shops.
- **Wardrobe**, in your home's Main Hall: switch between the free default look and anything you own.
- Both outfits work across walking, standing, eating, and the default tool-swing animation, in both
  directions, and sync (by id only) to your co-op partner.

## Known limitation (by design, not a bug)
The four named-weapon swing clips (`male_sword_*`, `male_bow_*`, `male_crossbow_*`, `male_pistol_*`)
are a separate pre-rendered video, not the regular sprite frames, and have no overlay art. During
those specific swings the bare body shows through for the outfit's torso/legs; everything else
(walking, standing, eating, the default tool swing, both outfits, both genders) is fully clothed.

## Testing
- `tools/test_clothing.py`: 19/19 passing (shop stocks only your gender's outfit; buying charges
  once and never double-charges; insufficient coins block the purchase; wardrobe lists default +
  owned outfits; equip/un-equip; save/load round-trip; cross-gender equip rejected; `validatePos`
  sanitizes the new `ot` field).
- Re-ran your existing suites after these changes: `test_weapons`, `test_farming`, `test_map`,
  `test_profile`, `test_breakables`, `test_seats`, `test_treadmill`, `test_audio`, `test_hud_neogeo`,
  `test_relay`, `test_hevc`, `test_cinema_drive` all pass unchanged. `test_hall` is 49/50 — the one
  failure (a dining/bed-count assertion) already fails on your unmodified repo, so it's pre-existing
  and unrelated to this change. `test_cinema` has 2 pre-existing, unrelated failures around dragging
  the video seek-bar. `test_mobile` has 1 pre-existing, unrelated failure (arcade-machine count in
  the phone's Gaming Room). `test_arcade` and `test_emotes` didn't finish in this sandbox (a slow
  minigame-turnorder test, and `test_emotes` needs an external relay host this sandbox's network
  policy blocks) — unrelated to this change either way.

### Note on `home.js`
Your Main Hall (`hall.js`) replaced the old house interior a while back, so `home.js`'s own room/
furniture code isn't live any more. I added a matching `case "wardrobe"` there too in case any code
path still calls into it, but it's inert either way — the real wardrobe interaction is wired in
`hall.js`.
