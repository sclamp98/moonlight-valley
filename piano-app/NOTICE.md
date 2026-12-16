# Piano app

This is AutoPiano (github.com/autopiano/autopiano, GPL-3.0 - see LICENSE; the full source of this build is in piano-app-source/), rebuilt for Moonlight Valley.

Changes from the original:
- All Chinese text translated to English (UI, song titles, comments).
- Removed: shop/affiliate section, footer and donation QR codes, friend-links page, share widgets, backend (LeanCloud) code.
- Song lyrics of copyrighted songs removed; the floating quotes above the piano are public-domain quotes about music.
- One stock photo wallpaper removed.
- Tone.js updated to 13.8.25 (13.4.9 breaks in current Chrome); built with Vite instead of webpack 2.
- Esc inside the app closes it (message to the game).
