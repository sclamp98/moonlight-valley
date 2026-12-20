"use strict";
/* Database-backed fixed-window rate limiter: one atomic upsert per check, shared by every server instance.
   (The legacy api/_mv.js limiter is per-instance memory only; this one is accurate on serverless hosts.) */

const HIT_SQL = `
  INSERT INTO rate_limits (key, window_start, hits, updated_at) VALUES ($1, now(), 1, now())
  ON CONFLICT (key) DO UPDATE SET
    window_start = CASE WHEN rate_limits.window_start <= now() - make_interval(secs => $2::double precision) THEN now() ELSE rate_limits.window_start END,
    hits         = CASE WHEN rate_limits.window_start <= now() - make_interval(secs => $2::double precision) THEN 1     ELSE rate_limits.hits + 1 END,
    updated_at   = now()
  RETURNING hits, GREATEST(1, CEIL(EXTRACT(EPOCH FROM (window_start + make_interval(secs => $2::double precision) - now()))))::int AS retry_after`;

/** rule = [max, windowSeconds]. Returns { ok, hits, retryAfter }. */
async function hit(q, key, [max, windowSec]) {
  const r = await q.maybeOne(HIT_SQL, [String(key).slice(0, 200), windowSec]);
  return { ok: r.hits <= max, hits: r.hits, retryAfter: r.retry_after };
}

/** Check several rules for one subject; stops at the first that is exceeded. */
async function hitAll(q, name, subject, rules) {
  for (let i = 0; i < rules.length; i++) {
    const r = await hit(q, `${name}:${i}:${subject}`, rules[i]);
    if (!r.ok) return r;
  }
  return { ok: true };
}

module.exports = { hit, hitAll };
