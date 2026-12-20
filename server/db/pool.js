"use strict";
/* PostgreSQL access (plain `pg`, parameterized queries only). Works with Neon's pooled or direct connection string and
   with any other PostgreSQL.

   Neon-pooler compatibility rules this file follows (the pooled endpoint is PgBouncer in transaction mode):
     * no startup parameters (no `options=-c ...`, no application_name): per-transaction limits use SET LOCAL instead
     * no session-level state: advisory locks are the transaction-scoped kind (pg_advisory_xact_lock) only
     * no LISTEN/NOTIFY, no WITH HOLD cursors
   Keep the pool small: on serverless hosts every warm instance holds its own pool. */
const { Pool } = require("pg");

const RETRYABLE = new Set(["40001", "40P01"]);       // serialization failure, deadlock detected

function wrap(runner) {
  const query = (text, params) => runner.query(text, params);
  return {
    query,
    /** All rows. */
    async rows(text, params) { return (await query(text, params)).rows; },
    /** Exactly the first row or null. */
    async maybeOne(text, params) { const r = await query(text, params); return r.rows[0] || null; },
    /** The first row; throws if there is none. */
    async one(text, params) { const r = await query(text, params); if (!r.rows[0]) throw new Error("expected one row"); return r.rows[0]; },
  };
}

function createDb({ connectionString, max = 5, log = console }) {
  if (!connectionString) throw new Error("createDb: connectionString is required");
  const pool = new Pool({ connectionString, max, idleTimeoutMillis: 10000, connectionTimeoutMillis: 8000, allowExitOnIdle: false });
  pool.on("error", (e) => { try { log.error("[mv-db] idle client error:", String(e && e.message).slice(0, 200)); } catch (x) { /* ignore */ } });
  const base = wrap(pool);

  /** Run fn(tx) inside one transaction. Retries on serialization failure / deadlock. tx has query/rows/maybeOne/one. */
  async function tx(fn, { isolation = "READ COMMITTED", timeoutMs = 8000, retries = 3 } = {}) {
    if (!/^(READ COMMITTED|REPEATABLE READ|SERIALIZABLE)$/.test(isolation)) throw new Error("bad isolation level");
    for (let attempt = 0; ; attempt++) {
      const client = await pool.connect();
      let released = false;
      const release = (err) => { if (!released) { released = true; client.release(err); } };
      try {
        await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);
        await client.query(`SET LOCAL statement_timeout = ${Math.max(100, timeoutMs | 0)}`);
        await client.query(`SET LOCAL idle_in_transaction_session_timeout = ${Math.max(1000, (timeoutMs | 0) + 5000)}`);
        const out = await fn(wrap(client));
        await client.query("COMMIT");
        release();
        return out;
      } catch (e) {
        let broken = false;
        try { await client.query("ROLLBACK"); } catch (x) { broken = true; }      // connection is unusable: tell the pool to discard it
        release(broken ? new Error("discard") : undefined);
        if (RETRYABLE.has(e && e.code) && attempt < retries) { await new Promise((r) => setTimeout(r, 15 * (attempt + 1) + Math.random() * 20)); continue; }
        throw e;
      }
    }
  }

  return { ...base, tx, pool, close: () => pool.end() };
}

module.exports = { createDb };
