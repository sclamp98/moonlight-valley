# Found it from your screenshot: Versus/Board Games were opening invisibly

## The bug

Your console screenshot gave it away. There were no errors at all from my code — which meant clicking
"⚔️ Versus" / "🎲 Board Games" WAS actually working and opening the booth correctly. It was just being
drawn completely **behind** your arcade cabinet's own CRT screen.

Your cabinet (`arcade/arcade_screen.js`'s `#mv-arcade`) uses `z-index: 9000` to make sure it sits on top of
everything else in the game. My Versus/Board Games booths were only `z-index: 32` — fine on their own, but
32 is nowhere near 9000, so they rendered invisibly underneath your cabinet screen. No error, no crash,
just literally nothing visible — exactly what you described.

**Fixed:** both booths (and their challenge-invite popups) now use `z-index: 9500`/`9600`, safely above the
cabinet's 9000.

## How I made sure this won't silently happen again

My existing tests never actually caught this, because they opened the booth directly through the code
(`LittleJSArcade.open()`) rather than the real way a player reaches it (walk to the cabinet, press E, click
the button on the photo). A test that only checks "is the element unhidden" can't catch a z-index problem
either — an invisible, buried element is still technically "unhidden."

So I added a new test to both files that does it the real way: walks to the actual cabinet, presses E like
a player would, clicks the real on-screen button, and then checks **what's actually the topmost element at
that spot on the page** (`document.elementFromPoint`) — not just whether the dialog element exists. I
verified this test genuinely catches the bug: reverted to the old z-index locally, re-ran it, and it failed
exactly where it should; put the fix back, and it passes.

## Files changed

- `cinema/littlejs_versus.js` — z-index 32→9500 (booth), 47→9600 (invite popup).
- `cinema/board_games.js` — same two z-index changes.
- `tools/test_littlejs_versus.py`, `tools/test_board_games.py` — new "real cabinet, real pixel" tests.

## Test results

- `tools/test_littlejs_versus.py`: **25/25**
- `tools/test_board_games.py`: **20/20**
- Confirmed both new tests fail on the old z-index and pass on the fix (not just a test that happens to
  pass either way).

## Please try this one on a real second device and tell me exactly what happens

This should be the actual fix this time, not a guess. Walk through it on two real devices and let me know
whether the booth now actually appears when you click, and whether a challenge/accept goes through.
