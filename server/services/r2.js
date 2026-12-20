"use strict";
/* Cloudflare R2 (S3-compatible) access WITHOUT an SDK: AWS Signature V4 query-string presigning.

   * Browsers upload straight to R2 with a short-lived presigned PUT URL (content-type is part of the signature), so file
     bytes never pass through the API/Vercel function body (4.5 MB limit).
   * The server confirms an upload with a presigned HEAD (exists? size? type?) before a row becomes 'ready'.
   * Reads: R2_PUBLIC_BASE_URL if set (public bucket / r2.dev / custom domain), otherwise a presigned GET.
   No credentials are ever sent to a browser; a presigned URL grants exactly one method on exactly one key until it expires.
   Verified offline against AWS's published SigV4 test vector (tools/test_v1_library.js). NOT verified against a live R2 bucket. */
const crypto = require("crypto");

const hmac = (k, d) => crypto.createHmac("sha256", k).update(d).digest();
const hex = (b) => b.toString("hex");
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const encPath = (p) => p.split("/").map(enc).join("/");

/** Low-level presign. `headers` are signed (host is always signed). Returns the full URL. */
function presignUrl({ method, host, path, query = {}, headers = {}, expires, accessKeyId, secretAccessKey, region = "auto", service = "s3", date = new Date(), scheme = "https" }) {
  const amz = date.toISOString().replace(/[:-]|\.\d{3}/g, "");            // 20130524T000000Z
  const day = amz.slice(0, 8), scope = `${day}/${region}/${service}/aws4_request`;
  const hdrs = { host, ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()])) };
  const names = Object.keys(hdrs).sort(), signedHeaders = names.join(";");
  const q = { ...query, "X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Credential": `${accessKeyId}/${scope}`, "X-Amz-Date": amz, "X-Amz-Expires": String(expires), "X-Amz-SignedHeaders": signedHeaders };
  const canonQuery = Object.keys(q).sort().map((k) => `${enc(k)}=${enc(q[k])}`).join("&");
  const canonical = [method, encPath(path), canonQuery, names.map((n) => `${n}:${hdrs[n]}\n`).join(""), signedHeaders, "UNSIGNED-PAYLOAD"].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", amz, scope, sha(canonical)].join("\n");
  const kDate = hmac("AWS4" + secretAccessKey, day), kRegion = hmac(kDate, region), kService = hmac(kRegion, service), kSigning = hmac(kService, "aws4_request");
  const signature = hex(hmac(kSigning, toSign));
  return `${scheme}://${host}${encPath(path)}?${canonQuery}&X-Amz-Signature=${signature}`;
}

function createR2({ config, fetchImpl = (typeof fetch === "function" ? fetch : null), now = () => new Date() }) {
  const c = config.r2;
  const configured = !!(c && c.accountId && c.accessKeyId && c.secretAccessKey && c.bucket);
  const host = configured ? (c.endpointHost || `${c.accountId}.r2.cloudflarestorage.com`) : null;
  const base = (key, method, extra = {}) => presignUrl({ method, host, path: `/${c.bucket}/${key}`, accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, date: now(), scheme: c.endpointScheme || "https", ...extra });
  const need = () => { if (!configured) { const e = new Error("r2 not configured"); e.code = "R2_NOT_CONFIGURED"; throw e; } };

  return {
    configured,
    /** Presigned PUT. The browser MUST send exactly this Content-Type. Max size is enforced at confirm time (R2 cannot sign Content-Length). */
    presignPut(key, contentType, ttlSec) { need(); return base(key, "PUT", { expires: ttlSec, headers: { "content-type": contentType } }); },
    /** Read URL for a browser. Presigned URLs are stable within a 30-minute window so CDN/browser caches can help. */
    readUrl(key, ttlSec = 7200) {
      if (c && c.publicBaseUrl) return `${c.publicBaseUrl.replace(/\/+$/, "")}/${encPath(key)}`;
      need(); const t = now().getTime(); return base(key, "GET", { expires: ttlSec, date: new Date(t - (t % (30 * 60 * 1000))) });
    },
    /** { exists, size, contentType } for a stored object (presigned HEAD). */
    async head(key) {
      need(); const r = await fetchImpl(base(key, "HEAD", { expires: 60 }), { method: "HEAD", signal: AbortSignal.timeout(8000) });
      if (r.status === 404) return { exists: false };
      if (!r.ok) { const e = new Error("r2 head failed " + r.status); e.code = "R2_ERROR"; throw e; }
      return { exists: true, size: parseInt(r.headers.get("content-length") || "-1", 10), contentType: r.headers.get("content-type") || "" };
    },
    async remove(key) {
      need(); const r = await fetchImpl(base(key, "DELETE", { expires: 60 }), { method: "DELETE", signal: AbortSignal.timeout(8000) });
      if (!r.ok && r.status !== 404) { const e = new Error("r2 delete failed " + r.status); e.code = "R2_ERROR"; throw e; }
    },
    /** First bytes of an object (to sniff the real file type). */
    async peek(key, n = 16) {
      need(); const r = await fetchImpl(base(key, "GET", { expires: 60 }), { headers: { Range: `bytes=0-${n - 1}` }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) { const e = new Error("r2 get failed " + r.status); e.code = "R2_ERROR"; throw e; }
      return Buffer.from(await r.arrayBuffer());
    },
  };
}
module.exports = { createR2, presignUrl };
