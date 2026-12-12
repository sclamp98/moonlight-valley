# Why "refused to connect" still showed up after the first fix

My first fix (allowing `'self'` in `frame-src`) was necessary but not enough. There are actually two
different CSP rules involved, controlling two different directions:

- `frame-src` (on the **parent** page, `index.html`) — "what am I allowed to put INSIDE an iframe?"
- `X-Frame-Options` / `frame-ancestors` (on the **child** page, `arcade-littlejs/index.html` itself) —
  "who is allowed to put ME inside an iframe?"

Your `vercel.json` sets `X-Frame-Options: DENY` and `frame-ancestors 'none'` for **every single page on the
site**, including `arcade-littlejs/index.html`. That header says "nobody, not even this same site, may frame
this page" — which is exactly the "refused to connect" error Chrome shows. My first fix only solved the
parent-page half of the problem.

**Also found while fixing this:** the test I strengthened last time was itself fooled the same way my first
fix was — it checked "did the iframe's `load` event fire", but a *blocked* frame navigation still fires `load`
(it just loads a blank error page instead). So the test passed even though the real page never got in. Rewrote
it to actually check the real bundle's game list rendered inside the frame — confirmed it now correctly FAILS
without this fix and PASSES with it.

## The fix

One new entry added to `vercel.json`'s `headers` array, scoped only to `arcade-littlejs/*`:
- `X-Frame-Options: SAMEORIGIN` (instead of `DENY`) — allows your own site to frame it, nothing else can.
- Its own `Content-Security-Policy` with `frame-ancestors 'self'` (instead of `'none'`), and reasonably open
  `script-src`/`style-src` etc. so the 50+ individual games inside the bundle aren't fighting your site's
  stricter policy.

Every other page on the site keeps the exact same strict headers as before — this only loosens things for the
one folder that needs to be framed by your own page.

## Test results

`tools/test_security_csp.py`: **ALL PASSED**, including a new check that `arcade-littlejs/*` responses carry
the override headers, and the strengthened "real content loaded" check (not just "load event fired").
Full regression: `test_littlejs_arcade.py` 22/22, `test_hud_neogeo.py` 48/48, `test_security_xss.py` ALL PASSED.

## To apply

Just these two files, same paths as before:
- `vercel.json` (replace entirely)
- `tools/test_security_csp.py` (replace entirely)

Redeploy after that and the blue cabinet should load for real.
