"use strict";
/* Analytics: an append-only event stream written by the services themselves (so numbers can't be faked by a client),
   plus a small allowlisted client-event endpoint for things only the browser knows (a movie was started).
   Daily rollups are recomputed idempotently by maintenance; the dashboard reads rollups for history and events for "today". */
const CLIENT_EVENTS = new Set(["library.play", "library.view", "cinema.open", "premium.view", "premium.launch"]);

function createAnalytics(db) {
  async function record(q, type, { userId = null, props = {} } = {}) {
    await q.query("INSERT INTO analytics_events (type, user_id, props) VALUES ($1, $2, $3::jsonb)", [type, userId, JSON.stringify(props || {})]);
  }
  /** Never lets analytics break the business operation. */
  async function safe(q, type, o) { try { await record(q, type, o); } catch (e) { /* analytics must never fail a request */ } }

  /** Recompute the rollups for each day in [today-days+1 .. today]. Safe to run any time, any number of times. */
  async function rollup(days = 3) {
    const r = await db.query(
      `WITH d AS (SELECT generate_series((now() AT TIME ZONE 'UTC')::date - ($1::int - 1), (now() AT TIME ZONE 'UTC')::date, interval '1 day')::date AS day),
            agg AS (
              SELECT (ts AT TIME ZONE 'UTC')::date AS day, type AS metric, ''::text AS dim, count(*)::numeric AS value
                FROM analytics_events WHERE ts >= ((now() AT TIME ZONE 'UTC')::date - ($1::int - 1))::timestamp AT TIME ZONE 'UTC' GROUP BY 1, 2
              UNION ALL
              SELECT (ts AT TIME ZONE 'UTC')::date, 'library.play.by_movie', props->>'movie', count(*)::numeric
                FROM analytics_events WHERE type = 'library.play' AND props ? 'movie' AND ts >= ((now() AT TIME ZONE 'UTC')::date - ($1::int - 1))::timestamp AT TIME ZONE 'UTC' GROUP BY 1, 3
              UNION ALL
              SELECT (ts AT TIME ZONE 'UTC')::date, 'premium.queue_wait_s.avg', '', avg((props->>'wait_s')::numeric)
                FROM analytics_events WHERE type = 'premium.promoted' AND props ? 'wait_s' AND ts >= ((now() AT TIME ZONE 'UTC')::date - ($1::int - 1))::timestamp AT TIME ZONE 'UTC' GROUP BY 1
            ),
            del AS (DELETE FROM analytics_daily WHERE day IN (SELECT day FROM d) RETURNING 1)
       INSERT INTO analytics_daily (day, metric, dim, value) SELECT day, metric, dim, value FROM agg WHERE dim IS NOT NULL
       ON CONFLICT (day, metric, dim) DO UPDATE SET value = EXCLUDED.value`, [days]);
    return { rows: r.rowCount };
  }

  async function purge(days) {
    const r = await db.query("DELETE FROM analytics_events WHERE ts < now() - make_interval(days => $1::int)", [days]);
    return r.rowCount;
  }

  /** Everything the Analytics + Overview sections need. */
  async function report(days = 30) {
    days = Math.min(Math.max(parseInt(days, 10) || 30, 1), 365);
    const series = await db.rows(
      `SELECT to_char(g.day, 'YYYY-MM-DD') AS day, e.type, count(e.id)::int AS n
         FROM (SELECT generate_series((now() AT TIME ZONE 'UTC')::date - ($1::int - 1), (now() AT TIME ZONE 'UTC')::date, interval '1 day')::date AS day) g
         LEFT JOIN analytics_events e ON (e.ts AT TIME ZONE 'UTC')::date = g.day
          AND e.type IN ('user.registered', 'user.login', 'library.play', 'premium.joined', 'premium.activated', 'premium.completed', 'premium.abandoned', 'ads.verified', 'ads.failed')
        GROUP BY g.day, e.type ORDER BY g.day`, [days]);
    const byDay = {};
    for (const r of series) { const d = (byDay[r.day] = byDay[r.day] || { day: r.day }); if (r.type) d[r.type] = r.n; }
    const totals = await db.rows(
      `SELECT type, count(*)::int AS n FROM analytics_events WHERE ts >= now() - make_interval(days => $1::int) GROUP BY type ORDER BY n DESC`, [days]);
    const top = await db.rows(
      `SELECT e.props->>'movie' AS movie_id, m.title, count(*)::int AS plays FROM analytics_events e LEFT JOIN movies m ON m.id::text = e.props->>'movie'
        WHERE e.type = 'library.play' AND e.ts >= now() - make_interval(days => $1::int) AND e.props ? 'movie' GROUP BY 1, 2 ORDER BY plays DESC LIMIT 10`, [days]);
    const wait = await db.maybeOne(
      `SELECT round(avg((props->>'wait_s')::numeric))::int AS avg_s, round(max((props->>'wait_s')::numeric))::int AS max_s FROM analytics_events
        WHERE type = 'premium.promoted' AND props ? 'wait_s' AND ts >= now() - make_interval(days => $1::int)`, [days]);
    const ends = await db.rows(
      `SELECT end_reason, count(*)::int AS n FROM reservations WHERE state = 'ended' AND ended_at >= now() - make_interval(days => $1::int) GROUP BY 1 ORDER BY n DESC`, [days]);
    return { days, series: Object.values(byDay), totals, topMovies: top, queueWait: wait || { avg_s: null, max_s: null }, reservationEnds: ends };
  }
  return { record, safe, rollup, purge, report, CLIENT_EVENTS };
}
module.exports = { createAnalytics, CLIENT_EVENTS };
