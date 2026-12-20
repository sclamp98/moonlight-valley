"use strict";
/* Movie library API.
   Admin:  genres, movies (CRUD + publish), presigned asset uploads, poster/banner/subtitle attachment
   Public: GET /library (published movies only; read-only), POST /events (allowlisted client analytics) */
const { check, isUuid } = require("../http/validate");
const { notFound, badRequest } = require("../http/errors");
const { hitAll } = require("../services/ratelimit");
const { HttpError } = require("../http/errors");

function register(route, services) {
  const { library, analytics, settings, db } = services;
  const id = (ctx, name = "id") => { if (!isUuid(ctx.params[name])) throw notFound(); return ctx.params[name].toLowerCase(); };
  const intId = (ctx) => { const n = parseInt(ctx.params.id, 10); if (!(n > 0) || String(n) !== ctx.params.id) throw notFound(); return n; };
  const MOVIE = {
    title: { type: "string", min: 1, max: 200 }, description: { type: "string", max: 4000, trim: false },
    year: { type: "int", min: 1888, max: 2100, nullable: true }, runtimeMin: { type: "int", min: 1, max: 1000, nullable: true },
    ageRating: { type: "string", max: 12, nullable: true }, sourceType: { type: "enum", values: ["gdrive", "youtube", "direct"] }, sourceRef: { type: "string", min: 1, max: 1000 },
    featured: { type: "bool" }, sortOrder: { type: "int", min: -100000, max: 100000 }, genreIds: { type: "intarray", max: 20 }, slug: { type: "string", min: 1, max: 80, re: /^[a-z0-9]+(-[a-z0-9]+)*$/, reMsg: "use lowercase letters, numbers and dashes" },
  };
  const req = (spec, keys) => Object.fromEntries(Object.entries(spec).map(([k, r]) => [k, keys.includes(k) ? { ...r, required: true } : r]));

  route("GET", "/admin/genres", { auth: "admin" }, async () => ({ genres: await library.listGenres() }));
  route("POST", "/admin/genres", { auth: "admin" }, async (ctx) => ({ genre: await library.createGenre(check(await ctx.json(2048), { name: { type: "string", required: true, min: 1, max: 40 }, sortOrder: { type: "int", min: -1000, max: 1000 } }), ctx) }));
  route("PUT", "/admin/genres/:id", { auth: "admin" }, async (ctx) => ({ genre: await library.updateGenre(intId(ctx), check(await ctx.json(2048), { name: { type: "string", min: 1, max: 40 }, sortOrder: { type: "int", min: -1000, max: 1000 } }), ctx) }));
  route("DELETE", "/admin/genres/:id", { auth: "admin" }, async (ctx) => { await library.deleteGenre(intId(ctx), ctx); return { ok: true }; });

  route("GET", "/admin/movies", { auth: "admin" }, async (ctx) => library.list(ctx.query));
  route("POST", "/admin/movies", { auth: "admin" }, async (ctx) => {
    const v = check(await ctx.json(16 * 1024), req(MOVIE, ["title", "sourceType", "sourceRef"]));
    return { id: await library.create(v, ctx) };
  });
  route("GET", "/admin/movies/:id", { auth: "admin" }, async (ctx) => { const m = await library.get(id(ctx)); if (!m) throw notFound(); return { movie: m }; });
  route("PUT", "/admin/movies/:id", { auth: "admin" }, async (ctx) => {
    const v = check(await ctx.json(16 * 1024), { ...MOVIE, version: { type: "int", required: true, min: 1 } });
    await library.update(id(ctx), v, ctx); return { ok: true, movie: await library.get(id(ctx)) };
  });
  route("POST", "/admin/movies/:id/status", { auth: "admin" }, async (ctx) => {
    const v = check(await ctx.json(2048), { status: { type: "enum", values: ["draft", "published", "archived"], required: true }, version: { type: "int", required: true, min: 1 } });
    await library.setStatus(id(ctx), v.status, v.version, ctx); return { ok: true, movie: await library.get(id(ctx)) };
  });
  route("DELETE", "/admin/movies/:id", { auth: "admin" }, async (ctx) => { await library.remove(id(ctx), ctx); return { ok: true }; });

  route("POST", "/admin/assets/upload-url", { auth: "admin" }, async (ctx) =>
    library.requestUpload(check(await ctx.json(4096), { kind: { type: "enum", values: ["poster", "banner", "subtitle"], required: true }, contentType: { type: "string", required: true, max: 60 }, size: { type: "int", required: true, min: 1, max: 100 * 1024 * 1024 }, filename: { type: "string", max: 200 } }), ctx));
  route("POST", "/admin/assets/:id/confirm", { auth: "admin" }, async (ctx) => library.confirmUpload(id(ctx), ctx));
  for (const field of ["poster", "banner"]) {
    route("PUT", `/admin/movies/:id/${field}`, { auth: "admin" }, async (ctx) => {
      const v = check(await ctx.json(2048), { assetId: { type: "uuid", required: true, nullable: true } });
      await library.attachImage(id(ctx), field, v.assetId, ctx); return { ok: true, movie: await library.get(id(ctx)) };
    });
  }
  route("POST", "/admin/movies/:id/subtitles", { auth: "admin" }, async (ctx) => {
    const v = check(await ctx.json(4096), { assetId: { type: "uuid", required: true }, lang: { type: "string", required: true, max: 12, re: /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/ }, label: { type: "string", required: true, min: 1, max: 40 }, isDefault: { type: "bool" } });
    const sid = await library.addSubtitle(id(ctx), v, ctx); return { id: sid, movie: await library.get(id(ctx)) };
  });
  route("DELETE", "/admin/movies/:id/subtitles/:sid", { auth: "admin" }, async (ctx) => { await library.removeSubtitle(id(ctx), id(ctx, "sid"), ctx); return { ok: true, movie: await library.get(id(ctx)) }; });

  /* ---- public ---- */
  route("GET", "/library", {}, async (ctx) => {
    ctx.res.setHeader("Cache-Control", "public, max-age=30, stale-while-revalidate=60");
    return library.publicCatalog();
  });
  route("POST", "/events", { auth: "user?" }, async (ctx) => {
    if (!(await settings.get("analytics.client_events_enabled"))) return { ok: true };
    const lim = await hitAll(db, "events", ctx.ipHash || ctx.ip, [[60, 60]]);
    if (!lim.ok) throw new HttpError(429, "rate_limited", "Too many events.", { retryAfter: lim.retryAfter });
    const v = check(await ctx.json(2048), { type: { type: "string", required: true, max: 40 }, movie: { type: "uuid" } });
    if (!analytics.CLIENT_EVENTS.has(v.type)) throw badRequest("Unknown event type.");
    await analytics.safe(db, v.type, { userId: ctx.user ? ctx.user.userId : null, props: v.movie ? { movie: v.movie } : {} });
    return { ok: true };
  });
}
module.exports = { register };
