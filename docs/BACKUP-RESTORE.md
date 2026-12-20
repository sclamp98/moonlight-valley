# Backup, restore and disaster recovery

Backups run from the command line on a trusted machine, never from the web, so a stolen admin session cannot read or overwrite the database.

## Back up
```
export DATABASE_URL_DIRECT=…   SECRETS_ENCRYPTION_KEY=…   PG_BIN=/usr/lib/postgresql/16/bin
npm run v1:backup -- --dir=backups --encrypt
```
Writes `mv-<timestamp>.dump(.enc)` plus a manifest (sha256, schema version, per-table row counts, admin count) and records the run in the dashboard (System tab). `--encrypt` uses AES-256-GCM with a key derived from `SECRETS_ENCRYPTION_KEY`: **keep that key separately; without it an encrypted backup cannot be opened.** Copy backups off the machine; schedule daily. The dashboard warns if no good backup exists for 8 days.

## Restore (always into a NEW, EMPTY database)
```
npm run v1:restore -- --file=backups/mv-….dump.enc --target=postgres://owner:…@host/new_db
```
Refuses: the live `DATABASE_URL`, a non-empty target, a checksum mismatch, a wrong/missing key. After restoring it verifies schema version, the single administrator and every table's row count against the manifest. Then run `v1:db-role` for the new database and point `DATABASE_URL` at it.

## Restore drill (do this quarterly)
```
npm run v1:restore -- --file=backups/mv-….dump --verify --admin-url=postgres://owner:…@host/postgres
```
Restores into a temporary database, verifies, drops it, and records `restore_test` in the dashboard.

## Disaster scenarios
| Situation | Do |
|---|---|
| Bad deploy | Redeploy previous build (schema is additive). |
| Data damaged | Restore latest backup into a new DB, verify, switch `DATABASE_URL`, rerun `v1:db-role`. |
| DB lost | Same, from the off-site copy. Reservations in flight are lost; players simply rejoin. |
| Admin locked out | `npm run v1:rotate-admin` from a trusted shell. |
| Secret key lost | Provider/ad secrets are unreadable: rotate them in the dashboard; old encrypted backups are unreadable. |
| Game broken after enabling v1 | Turn off `flags.library_backend` (or remove `v1Library` from `cinema/config.js`). |

Tested in this build against real PostgreSQL 16: backup, restore, app running on the restored DB, tamper/wrong-key refusals, encrypted backup, DR drill (`tools/test_v1_ops.js`). Not tested: Neon, very large databases.
