# Movie Library — Single Admin Setup

This replaces the old per-player "My Library / Room Library" feature with ONE
central Movie Library for the whole game. Only one Admin account can add,
edit or delete movies; everyone else (Single Player or Co-op, no account, no
login) gets the same read-only, always-on-and-synced library.

## 1. Required environment variables

Set these in your Vercel project (Settings → Environment Variables), same
place as the existing `ABLY_API_KEY` / `MV_ROOM_SECRET`:

| Variable | What it is |
|---|---|
| `KV_REST_API_URL` | Auto-filled when you attach a Vercel KV (Upstash Redis) store to the project — see step 2. |
| `KV_REST_API_TOKEN` | Auto-filled the same way. |
| `MV_ADMIN_PASSWORD_HASH` | The one Admin's password, hashed. Generate with step 3 below. **Never put the plain password here or anywhere in frontend code.** |
| `MV_ADMIN_SESSION_SECRET` | A random secret used to sign Admin session cookies. Must be a **different** value than `MV_ROOM_SECRET` (kept separate on purpose, so a leak of one secret can't be used against the other system). Generate with `openssl rand -hex 32`. |

`ABLY_API_KEY` and `MV_ROOM_SECRET` (already required by the co-op system)
are reused as-is — live "a movie was added/changed" pushes ride the same
Ably account, on their own channel (`mv:library`), with their own
subscribe-only tokens.

## 2. Central database (Vercel KV)

The library must live in one shared place, not a browser, so every device
sees the same collection. This project uses **Vercel KV** (Upstash Redis
under the hood), reached over its REST API — no new npm package, just
`fetch`.

1. In the Vercel dashboard: Project → Storage → Create Database → **KV**.
2. Connect it to this project. Vercel will automatically set
   `KV_REST_API_URL` and `KV_REST_API_TOKEN` for you — nothing to copy by
   hand.
3. Redeploy. `api/library-list.js` will report `configured: true` once both
   variables are present; until then the library still loads for everyone,
   just empty (it fails soft, never breaks the game).

If you use a different Upstash/Redis REST-compatible store instead of
Vercel's own KV integration, just set the same two variables yourself (the
Upstash "REST API" tab on your database gives you both values directly).

> Honest limitation: this was built and tested against a local stand-in for
> the Upstash REST wire protocol (see `tools/dev_api.js`'s `/__kv` route),
> because this sandbox has no network access to the real Upstash service.
> The request/response shape follows Upstash's documented REST API exactly
> (`POST` the command as a JSON array, e.g. `["GET", key]`), but it has not
> been exercised against the live service from here.

## 3. Generate the Admin password hash

Never hardcode the password. Instead, hash it once on your machine and put
only the hash in the environment variable:

```bash
node tools/hash_admin_password.js "your-chosen-admin-password"
```

This prints a line like:

```
MV_ADMIN_PASSWORD_HASH=09c853e72d780d73cf1ae600558a39ab:b5f0fb1923df875b567ee1740973a079ba06721c43217f9653f65c47feec2f13a6828c9ace75335acd82130ba02ef13dd25bfeb912b3444820917951d3b91699
```

Copy the whole `salt:hash` value (everything after the `=`) into the
`MV_ADMIN_PASSWORD_HASH` environment variable in Vercel. Nothing about the
real password is recoverable from this hash (`crypto.scryptSync`, 64-byte
derived key, random salt per generation).

To change the Admin password later, just run the script again with the new
password and update the environment variable — there's no "forgot password"
flow by design, since there's deliberately no email/registration system to
reset it through.

## 4. Generate the session secret

```bash
openssl rand -hex 32
```

Put the result in `MV_ADMIN_SESSION_SECRET`. This signs the httpOnly session
cookie issued on login (`mv_admin`); it is never sent to the browser in
readable form and is never the same value as `MV_ROOM_SECRET`.

## 5. Local testing

`tools/dev_api.js` (the existing local Vercel+Ably stand-in used by this
project's whole test suite) already ships with working test defaults for
all four new variables, plus an in-memory `/__kv` route and a fake Ably REST
publish endpoint, so `tools/test_admin_library.py` runs with zero setup:

```bash
python3 tools/test_admin_library.py
```

The test's Admin password is `test-admin-pw-123` (see the hash in
`tools/dev_api.js`) — change it in your own deployment before going live.

## 6. What happens if something isn't configured yet

- No `KV_REST_API_URL`/`TOKEN` → the public library endpoint
  (`/api/library-list`) still returns `200 {configured:false, movies:[]}` —
  every player still loads the game fine, the library panel just shows
  "Library isn't set up yet" instead of a crash.
- No `MV_ADMIN_PASSWORD_HASH`/`MV_ADMIN_SESSION_SECRET` → Admin login
  returns `503` with a message saying Admin login isn't configured. No
  public way exists to become Admin regardless of configuration state.
- No Ably configured (already true for projects that haven't set up co-op
  yet) → the library has no live cross-tab push, but still works correctly
  on open/refresh — the "where supported" part of the spec.
