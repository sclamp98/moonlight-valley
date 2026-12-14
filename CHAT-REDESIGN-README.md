# Cinema chat/controls redesign

Three files changed (`cinema/core.js`, `cinema/room.js`, `cinema/ui.js`), one new test
(`tools/test_chat_redesign.py`). Nothing else touched.

## What changed

**1. Fullscreen control auto-hide.** While fullscreen and the "Watch Together" panel is open, the
control strip (play/pause, seek bar, volume…) fades out after 3 seconds with no mouse movement, and
reappears instantly on the next movement. It never hides mid-drag on the seek bar.

**2. "C" now opens/closes chat — but only while you're actually watching.** "Watching" means the
exact same condition the existing arrow-key/space shortcuts already use: the panel is open, you're
fullscreen, or you're sitting on the cinema sofa. Everywhere else in the house, "C" still opens
Cooking exactly as before — nothing about Cooking was touched. (As a side effect this also fixed a
real pre-existing gap: "C" used to still pop open Cooking even while you were mid-movie, since
nothing had ever told the game to ignore it there.)

**3. Chat panel: compact, then expands, floating bottom-left, white/translucent.** It now opens
small, anchored at the bottom-left, with just a message box + Send — no history showing yet. The
moment the first message of the session (sent or received) exists, it expands to show the message
list, and stays expanded for the rest of the session (even if you close and reopen it) — you can
scroll up for earlier messages. Background is a white, semi-transparent floating card instead of the
old dark side panel.

**4. Emoji button on the chat bar.** A 🙂 button next to the message box opens a 30-emoji grid;
picking one inserts it into your message at the cursor (picker stays open so you can add a few in a
row). Closes on Escape or clicking elsewhere.

**5. Quick-reaction wheel.** A small round button appears near the chat button whenever you're
watching with your partner linked (and, in fullscreen, follows the same mouse-move-to-reveal/3s-idle
rule as the control panel). Click it for a row of 6 reaction emoji (👍❤️😂😮😢🎉); picking one floats a
big reaction near the chat corner for both of you — sent over the same real data channel chat
already uses. The set is a strict allow-list on both ends (`CinemaCore.REACTIONS` /
`validateReact`), so a forged/arbitrary emoji from a peer is silently dropped, same discipline as
every other message type already crossing that link.

One design call worth flagging: I built the reaction "wheel" as a compact row of emoji rather than a
literal circular/arc layout — more robust across screen sizes and touch devices. If you pictured an
actual circular menu, happy to adjust.

## Test results

New `tools/test_chat_redesign.py` (real two-browser WebRTC co-op, same harness as the existing chat
tests): **28/28 passed**, including the forged-reaction rejection and the real cross-browser
reaction delivery.

Full regression re-run, nothing else touched:
- `test_chat_shortcuts.py` 31/31
- `test_cinema.py` 195/197 (2 pre-existing failures — confirmed identical, byte-for-byte, on the
  unmodified original files before any of this change; a real-mouse seek-drag timing quirk in this
  sandbox, unrelated to this work)
- `test_cinema_drive.py` 46/46
- `test_hall_tv.py` 22/22
- `test_hud_neogeo.py` 48/48
- `test_littlejs_arcade.py` 22/22
- `test_security_csp.py` ALL PASSED
- `test_security_xss.py` ALL PASSED

(`test_social.py` / `test_tictactoe.py` couldn't run in this pass — they hit a `game.test` hostname
this sandbox can't resolve, an environment-only gap unrelated to anything changed here; neither
`social.js` nor the tic-tac-toe code was touched.)
