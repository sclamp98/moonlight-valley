# Landing Page + Social Hub (hall-only mode) + Piano — changed/new files

This zip contains ONLY the files that are new or changed for this feature. Everything else in your
repo is untouched — in particular, the full farm game ("Classic Farm Mode") is byte-for-byte the
same experience it always was; this feature sits entirely alongside it.

## What's new

1. **A landing page** (shown before anything else, for real players): a header with a logo
   placeholder, "Contact us" / "FAQ" / "Login" links (all placeholders — clicking them shows an
   alert for now, no backend yet), and in the middle two buttons:
   - **Play** → character creation (reuses the game's existing name/gender screen) → spawns you
     straight into the **Main Hall**, no outdoor map, no health/energy/water bars, no hotbar/inventory.
   - **Classic Farm Mode** → boots the full game exactly as it's always worked (outdoor map, HUD,
     everything).

2. **A Navigator panel** (only shown in the new hub mode): four buttons — Piano, Arcade, Treadmill,
   Cinema — that walk/teleport you to that thing. Gaming Room ↔ Cinema has no direct door, so the
   Navigator automatically routes you through the Main Hall first (you won't notice this, it just works).

3. **The piano**: walk up to it and press **E** — you sit at the stool and a two-octave on-screen +
   real-keyboard playable piano opens (bottom row Z S X D C V G B H N J M, top row Q 2 W 3 E R 5 T 6 Y 7 U).
   Every note you play is heard **live** by any co-op partner currently in the same room (nobody
   elsewhere "hears" it). Nothing is recorded or saved — this is live play only, as requested.
   Press Escape (or just walk) to stand up and close it.

## Changed files
- `hall.js` — one new line in the furniture-interaction dispatcher: pressing E on the piano now opens it (previously just flavor text).
- `index.html` — two new `<script>` tags (`cinema/piano.js`, `social.js`), in the correct load order.
- `profile.js` — new landing-page screen + its CSS, a `mode` flag (classic vs. hub), and `run()` now shows the
  landing page for real players. **The existing `?menu` automated-test path is completely untouched** — a new,
  separate `?landing` flag was added instead, specifically so this feature has its own test hook without touching
  the old one. (Verified: `tools/test_profile.py` and `tools/test_security_xss.py`, both of which rely on `?menu`,
  still pass 100%.)

## New files
- `social.js` — the Social Hub mode itself: enters the Main Hall, hides the HUD, builds and wires up the Navigator panel.
- `cinema/piano.js` — the piano: the on-screen keyboard, real-keyboard key bindings, sound playback, and the
  live co-op broadcast (reuses the game's existing generic realtime link — the same one co-op cinema uses — so
  no new backend or server code was needed).
- `assets/audio/piano/*.mp3` (24 files) — the actual piano note sounds, two octaves. These are the MIT-licensed
  samples from Felipe Fialho's open-source `piano` project (only the audio was reused, not that project's code);
  full attribution + license text is in `assets/audio/piano/NOTICE.md`.
- `tools/test_social.py` — a new automated test for all of the above (see Test results below).

## Test results (just run, against this exact code)
- **`tools/test_social.py` (new): 24 / 24** — covers: the landing page's header/Play/Classic buttons; spawning
  into the Main Hall with the HUD hidden and the Navigator visible; all four Navigator destinations including the
  two-hop Gaming-Room↔Cinema route; sitting at the piano, that note keys don't accidentally stand you back up;
  Escape closing it; that Classic Farm Mode still boots the full farm with the HUD intact and no Navigator panel;
  and a real two-browser co-op test (same fake-relay harness `test_relay.py` uses) proving one player's note is
  heard live by a partner in the same room and NOT by a third player with no link to them.
- Full existing regression suite re-run against this code, to confirm nothing else broke:
  - `tools/test_cinema.py`: 196 / 197 (the one failure is the same long-standing, pre-existing seek-bar-drag flake this project has always had — unrelated to this feature)
  - `tools/test_seats.py`: ALL PASSED
  - `tools/test_hall.py`: 49 / 50 (the one pre-existing dining/bed failure, unchanged)
  - `tools/test_profile.py`: 15 / 15 — confirms the `?menu` boot path used by other tests is unaffected
  - `tools/test_security_xss.py`: ALL PASSED — same `?menu` path, unaffected
  - `tools/test_relay.py`: 51 / 51
  - `tools/test_mobile.py`: 58 / 59 (matches this project's existing baseline)
  - `tools/test_admin_library.py`: couldn't be re-run in this pass — this sandbox has port 8151 permanently
    reserved by something outside my control (confirmed with a plain Python socket bind, independent of any of my
    own processes). This is an environment quirk, not a code issue: the Movie Library code itself was not touched
    by this feature, and it tested 37/37 clean earlier in this project. If you'd like, I can re-verify it in a
    fresh session.

## To add this to your repo
Copy these files over your current ones (same folder structure as this zip), keeping everything else as-is.
