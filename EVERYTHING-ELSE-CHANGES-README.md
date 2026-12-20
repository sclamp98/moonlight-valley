# Everything else (per your "do it all in one go, just leave the Versus bug" message)

This is one combined delivery covering every remaining item from your big list, except the Versus/Board-Games
bug you explicitly told me to leave alone — that's untouched.

## How to apply
Copy these files into your repo at the same paths, overwriting what's there (all are either brand-new files or
small, targeted edits to files you already have):
```
cinema/core.js
cinema/room.js
cinema/ui.js
cinema/foosball_net.js          <- NEW
cinema/pool_net.js              <- NEW
index.html
minigames/foosball/foosball.js
mobile.js
tools/test_chat_redesign.py
tools/test_foosball_net.py      <- NEW
tools/test_fullscreen_f.py      <- NEW
tools/test_general_social.py    <- NEW
tools/test_mobile_v2.py         <- NEW
tools/test_pool_net.py          <- NEW
```
Nothing else needs to change. Your pool/foosball tables, Versus booth, and Connect Four are otherwise untouched.

## 1. Every arcade game, playable with your partner
- **Pool** (`cinema/pool_net.js`): challenge from the pool table, real two-device match over the actual
  vendored pool game. Shots are deterministic — the exact same aim/power replayed on both screens produces the
  identical physics outcome on both tables, not just "a message was sent." Verified: the white ball lands in
  the pixel-identical spot on both screens after a real shot. A forged "shoot for me" message sent on the
  wrong turn is rejected — only the real current turn-holder's shot is ever trusted.
- **Foosball** (`cinema/foosball_net.js`): challenge from the foosball table. Since foosball is simultaneous
  (both of you can move at once, unlike pool's turn-based play), two independent physics loops would drift
  apart within seconds — so one device (whoever challenges) runs the one real simulation, and streams the
  live game state to the other several times a second; the second device never runs its own physics, it only
  draws what arrives. Your partner's own key presses are read on their device and relayed back to move their
  team on the host's simulation. Verified end-to-end: a key press on the guest's screen visibly moves the
  figures in the host's real simulation, and a goal scored there updates the score on both screens.
- Versus (single-player score battles) and Board Games (Connect Four) were built earlier and are not touched
  here — their "few problems" you mentioned are still outstanding, as instructed.

## 2. General chat & emoji wheel (built earlier, not new this round — included for completeness)
"I" opens the customizable reaction wheel, "C" opens instant chat, both usable anywhere in the Social Hub
(not just while watching a movie).

## 3. Cinema fullscreen cleanup + "F" key (`cinema/ui.js`)
- While a movie is fullscreen, the paste-link/change-video row is hidden — only the player controls show.
- Press "F" while sitting/watching to toggle fullscreen on and off (mirrors the usual video-site shortcut).
  Leave the house entirely to the farm and "F" goes back to being the farm's own hoe-use hotkey, exactly as
  before — the two never collide.

## 4. Mobile overhaul (`mobile.js`)
- Phone browsers lock to landscape and go fullscreen on first tap (best-effort — depends on what the phone's
  own browser allows).
- Walking up to the Main Hall <-> Gaming Room doorway now enters on its own, no tap needed — just like moving
  between rooms should feel. Everything else that has a real consequence (the front door back to the farm, the
  cellar stairs into the cinema) still needs a deliberate tap, on purpose.
  - Found and fixed two real bugs here before shipping: walking in the front door was instantly ejecting the
    player straight back outside (the entry point sits right next to the door you just came through), and the
    same thing would have happened on the Gaming Room's own doorway, bouncing a player back and forth forever.
    Both are fixed with a short pause right after any automatic door-entry.
- Tap-and-release still opens the old kiss/hug/slap/kneel wheel; **holding the emote button for 1 second**
  opens the same general reaction wheel "I" opens on desktop.
- Any open mobile panel (chat, reactions, co-op, an arcade screen, the movie library, etc.) now has a way to
  close it by tapping anywhere outside it, as well as the existing Escape-style dismiss.
- Arcade, foosball and pool all show "this only works on a desktop browser right now" on a phone, instead of a
  broken half-working screen.

## Testing
Five new automated test files (`test_pool_net`, `test_foosball_net`, `test_fullscreen_f`, `test_general_social`,
`test_mobile_v2`), each running two real simulated browsers where relevant, all passing cleanly with zero
browser errors. The complete existing regression suite was re-run after every change in this batch — nothing
broke; the only non-100% files (`test_mobile.py` at 55/59) show the exact same pre-existing, unrelated failures
confirmed on an untouched copy of the repo before any of this work began.
