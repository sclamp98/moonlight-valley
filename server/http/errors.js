"use strict";
/* HTTP errors. Anything that is not an HttpError becomes a generic 500: internal messages, stack traces, file paths
   and SQL never reach a client (they are logged server-side, truncated, with the request id for correlation). */
class HttpError extends Error {
  constructor(status, code, message, details) { super(message); this.status = status; this.code = code; this.details = details; }
}
const badRequest = (message, details) => new HttpError(400, "bad_request", message || "The request is not valid.", details);
const unauthenticated = () => new HttpError(401, "unauthenticated", "Sign in required.");
const forbidden = (code = "forbidden", message = "This request isn't allowed.") => new HttpError(403, code, message);
const notFound = () => new HttpError(404, "not_found", "Not found.");
const invalid = (details) => new HttpError(422, "invalid", "Some values are not valid.", details);

module.exports = { HttpError, badRequest, unauthenticated, forbidden, notFound, invalid };
