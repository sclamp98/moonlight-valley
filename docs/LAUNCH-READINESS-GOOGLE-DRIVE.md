# Launch readiness: Google Drive player

The Drive player is **unchanged** by this work: client-side OAuth (Google Identity Services token flow), no refresh token, no server-side Drive access. Facts checked against Google's documentation during planning:

* **Testing mode:** at most 100 test users, authorizations expire after 7 days. Fine for development.
* **Restricted scope:** `drive.readonly` is a *restricted* scope. Going to **Production** for the public requires app verification and a third-party security assessment. Until then an unverified app is capped at 100 new users over its lifetime and shows a warning screen.
* **Terms:** Google's Drive API terms expect consent and that you do not use Drive as a general public video CDN. Heavy public traffic from one Drive file can be rate-limited by Google (quota errors).

## Checklist before public launch
1. Decide: verify the restricted scope (cost/time), or move movie files to storage you control (e.g. R2 or a CDN) and use `source type = direct` in the library. The new library already supports `direct` https sources, so the migration is data-only.
2. Keep OAuth in Testing mode while < 100 users; add testers in the consent screen.
3. Publish privacy policy and terms URLs on the consent screen.
4. Test large files, HEVC fallback and seeking on the real domain.
5. Monitor Drive quota errors; keep YouTube/direct as a fallback.

Nothing here blocks the new system: the dashboard stores only the Drive file ID, never credentials.
