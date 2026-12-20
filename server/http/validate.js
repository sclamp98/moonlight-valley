"use strict";
/* Small strict validators for request bodies. No coercion: "5" is not a number. Failures become 422 with per-field messages. */
const { invalid, badRequest } = require("./errors");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function check(body, spec) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw badRequest("Send a JSON object.");
  const out = {}, problems = [];
  for (const [k, rule] of Object.entries(spec)) {
    const v = body[k];
    if (v === undefined) { if (rule.required) problems.push({ key: k, error: "is required" }); else if ("default" in rule) out[k] = rule.default; continue; }
    if (v === null) { if (rule.nullable) out[k] = null; else problems.push({ key: k, error: "cannot be null" }); continue; }
    switch (rule.type) {
      case "string": {
        if (typeof v !== "string") { problems.push({ key: k, error: "must be text" }); break; }
        const s = rule.trim === false ? v : v.trim();
        if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)) { problems.push({ key: k, error: "contains control characters" }); break; }
        if (s.length < (rule.min || 0) || s.length > (rule.max || 1000)) { problems.push({ key: k, error: `must be ${rule.min || 0}-${rule.max || 1000} characters` }); break; }
        if (rule.re && !rule.re.test(s)) { problems.push({ key: k, error: rule.reMsg || "has an invalid format" }); break; }
        out[k] = s; break; }
      case "int": if (!Number.isInteger(v) || v < (rule.min ?? -2147483648) || v > (rule.max ?? 2147483647)) problems.push({ key: k, error: `must be a whole number ${rule.min ?? ""}..${rule.max ?? ""}` }); else out[k] = v; break;
      case "bool": if (typeof v !== "boolean") problems.push({ key: k, error: "must be true or false" }); else out[k] = v; break;
      case "uuid": if (typeof v !== "string" || !UUID.test(v)) problems.push({ key: k, error: "must be an id" }); else out[k] = v.toLowerCase(); break;
      case "enum": if (!rule.values.includes(v)) problems.push({ key: k, error: "must be one of " + rule.values.join(", ") }); else out[k] = v; break;
      case "intarray": if (!Array.isArray(v) || v.length > (rule.max || 50) || !v.every((x) => Number.isInteger(x) && x > 0)) problems.push({ key: k, error: "must be a list of ids" }); else out[k] = [...new Set(v)]; break;
      default: problems.push({ key: k, error: "unsupported rule" });
    }
  }
  if (problems.length) throw invalid(problems);
  return out;
}
const isUuid = (s) => typeof s === "string" && UUID.test(s);
module.exports = { check, isUuid, UUID };
