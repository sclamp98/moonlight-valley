"use strict";
/* Audit logging. Append-only table (see migration 0001). Call with a `db` or an open transaction `tx` so a change
   and its audit row commit or roll back together.

   Never put secrets in `meta`: values under keys that look sensitive are replaced before storing. */
const SENSITIVE = /pass(word)?|secret|token|(api|private|encryption|signing|access|secret)[_-]?key|hash|cookie|authorization|credential/i;   // a bare "key" is NOT sensitive (settings changes are logged as {key, from, to})

function clean(value, depth = 0) {
  if (depth > 4) return "[deep]";
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return value.length > 500 ? value.slice(0, 500) + "…" : value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => clean(v, depth + 1));
  if (value && typeof value === "object") {
    const out = {};
    for (const k of Object.keys(value).slice(0, 50)) out[k] = SENSITIVE.test(k) ? "[redacted]" : clean(value[k], depth + 1);
    return out;
  }
  return null;
}

/**
 * @param q       db or tx (has .query)
 * @param entry   { actorType, actorId, action, outcome, targetType, targetId, meta }
 * @param ctx     request context (optional): supplies ipHash, userAgent, requestId
 */
async function audit(q, entry, ctx) {
  const e = entry || {};
  await q.query(
    `INSERT INTO audit_logs (actor_type, actor_id, action, outcome, target_type, target_id, ip_hash, user_agent, request_id, meta)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [e.actorType || "system", e.actorId == null ? null : String(e.actorId), e.action, e.outcome || "success",
      e.targetType || null, e.targetId == null ? null : String(e.targetId),
      ctx ? ctx.ipHash : null, ctx && ctx.userAgent ? String(ctx.userAgent).slice(0, 200) : null, ctx ? ctx.requestId : null,
      JSON.stringify(clean(e.meta || {}))]
  );
}

module.exports = { audit, clean };
