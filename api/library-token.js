"use strict";
/* POST /api/library-token  { clientId? }  -> an Ably TokenRequest limited to SUBSCRIBE ONLY on "mv:library".
   PUBLIC — anyone may call this (no password, no invite code): it's how a player (Single Player or Co-op, no
   login) hears "the library changed" live. The token can never publish or use presence on that channel, so a
   holder of it cannot inject a fake "library changed" ping with made-up content, and even if they could, clients
   never treat the push's payload as library data — only as a cue to call /api/library-list again (see
   api/_store.js's comment on pingLibraryChange). Same signing helper api/auth.js already uses (api/_mv.js). */
const mv = require("./_mv");

module.exports = mv.endpoint("libToken", async (req, res) => {
  const cfg = mv.config();
  if (!cfg) return mv.send(res, 200, { ok: false, reason: "not_configured" });   // not fatal: the library still works, just without live push
  const b = await mv.readJson(req);
  const clientId = b && mv.CLIENT_RE.test(b.clientId || "") ? b.clientId : "lib-" + Math.random().toString(36).slice(2, 10);
  const capability = { "mv:library": ["subscribe"] };
  return mv.send(res, 200, Object.assign({ ok: true }, mv.tokenRequest(cfg, { clientId, capability })));
});
