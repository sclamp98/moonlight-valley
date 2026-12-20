"use strict";
/* Movie library: metadata in PostgreSQL, posters/banners/subtitles in R2, movie FILES on Google Drive/YouTube/direct URL.
   Every write is one transaction with an audit row. Updates quote the `version` they read (optimistic concurrency), so two
   admin tabs can't silently overwrite each other. */
const crypto = require("crypto");
const { HttpError, notFound, invalid } = require("../http/errors");
const { audit } = require("../audit");

const ASSET_TYPES = {
  poster:   { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" },
  banner:   { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" },
  subtitle: { "text/vtt": "vtt", "application/x-subrip": "srt" },
};
const SIZE_SETTING = { poster: "library.poster_max_kb", banner: "library.banner_max_kb", subtitle: "library.subtitle_max_kb" };

/** Real file type check on the first bytes: the declared Content-Type alone is never trusted. */
function sniffOk(contentType, head) {
  if (contentType === "image/jpeg") return head.length > 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  if (contentType === "image/png") return head.length > 7 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (contentType === "image/webp") return head.length > 11 && head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP";
  const txt = head.toString("utf8").replace(/^﻿/, "");
  if (contentType === "text/vtt") return txt.startsWith("WEBVTT");
  if (contentType === "application/x-subrip") return /^\s*\d+\s*\r?\n/.test(txt);
  return false;
}

/** Accept what an admin would naturally paste (a Drive share link, a YouTube URL) and store only the id/URL we need. */
function normalizeSource(type, ref) {
  const bad = (m) => invalid([{ key: "sourceRef", error: m }]);
  ref = String(ref || "").trim();
  if (type === "gdrive") {
    const m = /\/file\/d\/([A-Za-z0-9_-]{10,100})/.exec(ref) || /[?&]id=([A-Za-z0-9_-]{10,100})/.exec(ref);
    const id = m ? m[1] : ref;
    if (!/^[A-Za-z0-9_-]{10,100}$/.test(id)) throw bad("Paste a Google Drive file id or share link.");
    return id;
  }
  if (type === "youtube") {
    const m = /(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/)([A-Za-z0-9_-]{11})/.exec(ref);
    const id = m ? m[1] : ref;
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) throw bad("Paste a YouTube video id or link.");
    return id;
  }
  if (type === "direct") {
    let u; try { u = new URL(ref); } catch (e) { throw bad("Enter a full https:// address."); }
    if (u.protocol !== "https:" || u.username || u.password || !/\.[a-z]{2,}$/i.test(u.hostname) || ref.length > 1000) throw bad("Direct links must be public https:// addresses.");
    return u.toString();
  }
  throw invalid([{ key: "sourceType", error: "must be gdrive, youtube or direct" }]);
}

const slugify = (s) => String(s).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "movie";

function createLibrary(services) {
  const { db, settings, r2 } = services;
  const MOVIE_COLS = `m.id, m.slug, m.title, m.description, m.year, m.runtime_min, m.age_rating, m.status, m.source_type, m.source_ref, m.featured, m.sort_order,
                      m.poster_asset_id, m.banner_asset_id, m.version, m.created_at, m.updated_at, m.published_at`;

  async function loadGenres(ids) {
    if (!ids.length) return new Map();
    const rows = await db.rows("SELECT mg.movie_id, g.id, g.slug, g.name FROM movie_genres mg JOIN genres g ON g.id = mg.genre_id WHERE mg.movie_id = ANY($1::uuid[]) ORDER BY g.sort_order, g.name", [ids]);
    const map = new Map(); for (const r of rows) { if (!map.has(r.movie_id)) map.set(r.movie_id, []); map.get(r.movie_id).push({ id: r.id, slug: r.slug, name: r.name }); }
    return map;
  }
  const assetUrl = (key) => { try { return r2.readUrl(key); } catch (e) { return null; } };

  async function present(rows, { withSubs = false } = {}) {
    const ids = rows.map((r) => r.id), genres = await loadGenres(ids);
    const assetIds = [...new Set(rows.flatMap((r) => [r.poster_asset_id, r.banner_asset_id]).filter(Boolean))];
    const assets = assetIds.length ? new Map((await db.rows("SELECT id, r2_key FROM assets WHERE id = ANY($1::uuid[]) AND status = 'ready'", [assetIds])).map((a) => [a.id, a.r2_key])) : new Map();
    const subs = withSubs && ids.length ? await db.rows(`SELECT s.id, s.movie_id, s.lang, s.label, s.is_default, a.r2_key, a.id AS asset_id FROM movie_subtitles s JOIN assets a ON a.id = s.asset_id WHERE s.movie_id = ANY($1::uuid[]) AND a.status = 'ready' ORDER BY s.lang`, [ids]) : [];
    return rows.map((r) => ({
      id: r.id, slug: r.slug, title: r.title, description: r.description, year: r.year, runtimeMin: r.runtime_min, ageRating: r.age_rating, status: r.status,
      source: { type: r.source_type, ref: r.source_ref }, featured: r.featured, sortOrder: r.sort_order, version: r.version, genres: genres.get(r.id) || [],
      posterAssetId: r.poster_asset_id, bannerAssetId: r.banner_asset_id,
      posterUrl: assets.has(r.poster_asset_id) ? assetUrl(assets.get(r.poster_asset_id)) : null, bannerUrl: assets.has(r.banner_asset_id) ? assetUrl(assets.get(r.banner_asset_id)) : null,
      createdAt: r.created_at, updatedAt: r.updated_at, publishedAt: r.published_at,
      ...(withSubs ? { subtitles: subs.filter((s) => s.movie_id === r.id).map((s) => ({ id: s.id, assetId: s.asset_id, lang: s.lang, label: s.label, isDefault: s.is_default, url: assetUrl(s.r2_key) })) } : {}),
    }));
  }

  async function uniqueSlug(q, base, exceptId) {
    for (let i = 0; i < 50; i++) {
      const cand = i === 0 ? base : `${base.slice(0, 70)}-${i + 1}`;
      const hit = await q.maybeOne("SELECT id FROM movies WHERE slug = $1 AND ($2::uuid IS NULL OR id <> $2)", [cand, exceptId || null]);
      if (!hit) return cand;
    }
    return `${base.slice(0, 60)}-${crypto.randomBytes(3).toString("hex")}`;
  }
  async function setGenres(t, movieId, genreIds) {
    await t.query("DELETE FROM movie_genres WHERE movie_id = $1", [movieId]);
    if (genreIds && genreIds.length) {
      const ok = await t.rows("SELECT id FROM genres WHERE id = ANY($1::int[])", [genreIds]);
      if (ok.length !== genreIds.length) throw invalid([{ key: "genreIds", error: "contains an unknown genre" }]);
      await t.query("INSERT INTO movie_genres (movie_id, genre_id) SELECT $1, unnest($2::int[])", [movieId, genreIds]);
    }
  }
  const mapUnique = (e) => { if (e && e.code === "23505") throw new HttpError(409, "conflict", "That value is already in use."); throw e; };

  return {
    /* ---------------- genres ---------------- */
    listGenres: () => db.rows("SELECT g.id, g.slug, g.name, g.sort_order AS \"sortOrder\", (SELECT count(*)::int FROM movie_genres mg WHERE mg.genre_id = g.id) AS movies FROM genres g ORDER BY g.sort_order, g.name"),
    async createGenre(v, ctx) {
      const slug = slugify(v.name).slice(0, 40);
      try { return await db.tx(async (t) => { const g = await t.one("INSERT INTO genres (slug, name, sort_order) VALUES ($1, $2, $3) RETURNING id, slug, name, sort_order AS \"sortOrder\"", [slug, v.name, v.sortOrder || 0]); await audit(t, { actorType: "admin", actorId: ctx.admin.id, action: "admin.genre.create", targetType: "genre", targetId: g.id, meta: { name: v.name } }, ctx); return g; }); } catch (e) { return mapUnique(e); }
    },
    async updateGenre(id, v, ctx) {
      try { const g = await db.maybeOne("UPDATE genres SET name = COALESCE($2, name), sort_order = COALESCE($3, sort_order) WHERE id = $1 RETURNING id, slug, name, sort_order AS \"sortOrder\"", [id, v.name || null, v.sortOrder ?? null]); if (!g) throw notFound(); await audit(db, { actorType: "admin", actorId: ctx.admin.id, action: "admin.genre.update", targetType: "genre", targetId: id }, ctx); return g; } catch (e) { return mapUnique(e); }
    },
    async deleteGenre(id, ctx) {
      try { const r = await db.query("DELETE FROM genres WHERE id = $1", [id]); if (!r.rowCount) throw notFound(); await audit(db, { actorType: "admin", actorId: ctx.admin.id, action: "admin.genre.delete", targetType: "genre", targetId: id }, ctx); }
      catch (e) { if (e && e.code === "23503") throw new HttpError(409, "in_use", "Movies still use this genre. Remove it from them first."); throw e; }
    },

    /* ---------------- movies ---------------- */
    async list({ status, q, genre, limit = 50, offset = 0 } = {}) {
      limit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200); offset = Math.max(parseInt(offset, 10) || 0, 0);
      const where = [], args = [];
      if (status && ["draft", "published", "archived"].includes(status)) { args.push(status); where.push(`m.status = $${args.length}`); }
      if (q) { args.push("%" + String(q).toLowerCase().replace(/[\\%_]/g, (c) => "\\" + c) + "%"); where.push(`lower(m.title) LIKE $${args.length}`); }
      if (genre && /^[a-z0-9-]+$/.test(genre)) { args.push(genre); where.push(`EXISTS (SELECT 1 FROM movie_genres mg JOIN genres g ON g.id = mg.genre_id WHERE mg.movie_id = m.id AND g.slug = $${args.length})`); }
      const w = where.length ? "WHERE " + where.join(" AND ") : "";
      const total = (await db.one(`SELECT count(*)::int AS n FROM movies m ${w}`, args)).n;
      const rows = await db.rows(`SELECT ${MOVIE_COLS} FROM movies m ${w} ORDER BY m.sort_order, m.title LIMIT ${limit} OFFSET ${offset}`, args);
      return { total, movies: await present(rows) };
    },
    async get(id) { const r = await db.maybeOne(`SELECT ${MOVIE_COLS} FROM movies m WHERE m.id = $1`, [id]); return r ? (await present([r], { withSubs: true }))[0] : null; },

    async create(v, ctx) {
      const ref = normalizeSource(v.sourceType, v.sourceRef);
      return db.tx(async (t) => {
        const slug = await uniqueSlug(t, v.slug || slugify(v.title));
        const r = await t.one(`INSERT INTO movies (slug, title, description, year, runtime_min, age_rating, source_type, source_ref, featured, sort_order)
                               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [slug, v.title, v.description || "", v.year ?? null, v.runtimeMin ?? null, v.ageRating ?? null, v.sourceType, ref, !!v.featured, v.sortOrder || 0]);
        await setGenres(t, r.id, v.genreIds);
        await audit(t, { actorType: "admin", actorId: ctx.admin.id, action: "admin.movie.create", targetType: "movie", targetId: r.id, meta: { title: v.title } }, ctx);
        return r.id;
      });
    },
    async update(id, v, ctx) {
      return db.tx(async (t) => {
        const cur = await t.maybeOne("SELECT * FROM movies WHERE id = $1 FOR UPDATE", [id]); if (!cur) throw notFound();
        if (cur.version !== v.version) throw new HttpError(409, "version_conflict", "This movie was changed somewhere else. Reload and try again.");
        const type = v.sourceType || cur.source_type, ref = v.sourceRef !== undefined || v.sourceType ? normalizeSource(type, v.sourceRef !== undefined ? v.sourceRef : cur.source_ref) : cur.source_ref;
        const slug = v.slug && v.slug !== cur.slug ? await uniqueSlug(t, v.slug, id) : cur.slug;
        const pick = (k, cv) => (v[k] === undefined ? cv : v[k]);
        await t.query(`UPDATE movies SET slug=$2, title=$3, description=$4, year=$5, runtime_min=$6, age_rating=$7, source_type=$8, source_ref=$9, featured=$10, sort_order=$11, version=version+1, updated_at=now() WHERE id=$1`,
          [id, slug, pick("title", cur.title), pick("description", cur.description), pick("year", cur.year), pick("runtimeMin", cur.runtime_min), pick("ageRating", cur.age_rating), type, ref, pick("featured", cur.featured), pick("sortOrder", cur.sort_order)]);
        if (v.genreIds !== undefined) await setGenres(t, id, v.genreIds);
        await audit(t, { actorType: "admin", actorId: ctx.admin.id, action: "admin.movie.update", targetType: "movie", targetId: id, meta: { fields: Object.keys(v).filter((k) => k !== "version") } }, ctx);
      });
    },
    async setStatus(id, status, version, ctx) {
      return db.tx(async (t) => {
        const cur = await t.maybeOne("SELECT * FROM movies WHERE id = $1 FOR UPDATE", [id]); if (!cur) throw notFound();
        if (cur.version !== version) throw new HttpError(409, "version_conflict", "This movie was changed somewhere else. Reload and try again.");
        if (status === "published") {
          const poster = cur.poster_asset_id && await t.maybeOne("SELECT 1 AS x FROM assets WHERE id = $1 AND status = 'ready'", [cur.poster_asset_id]);
          if (!poster) throw new HttpError(422, "needs_poster", "Add a poster before publishing.");
        }
        await t.query("UPDATE movies SET status = $2, published_at = CASE WHEN $2 = 'published' THEN COALESCE(published_at, now()) ELSE published_at END, version = version + 1, updated_at = now() WHERE id = $1", [id, status]);
        await audit(t, { actorType: "admin", actorId: ctx.admin.id, action: "admin.movie.status", targetType: "movie", targetId: id, meta: { from: cur.status, to: status } }, ctx);
      });
    },
    async remove(id, ctx) {
      return db.tx(async (t) => {
        const cur = await t.maybeOne("SELECT status FROM movies WHERE id = $1 FOR UPDATE", [id]); if (!cur) throw notFound();
        if (cur.status === "published") throw new HttpError(409, "published", "Unpublish (archive) a movie before deleting it.");
        const subs = await t.rows("SELECT asset_id FROM movie_subtitles WHERE movie_id = $1", [id]);
        await t.query("DELETE FROM movie_subtitles WHERE movie_id = $1", [id]);
        await t.query("DELETE FROM movies WHERE id = $1", [id]);          // poster/banner/subtitle assets become unreferenced and are swept by maintenance
        await audit(t, { actorType: "admin", actorId: ctx.admin.id, action: "admin.movie.delete", targetType: "movie", targetId: id, meta: { subtitles: subs.length } }, ctx);
      });
    },

    /* ---------------- assets ---------------- */
    async requestUpload({ kind, contentType, size, filename }, ctx) {
      const ext = (ASSET_TYPES[kind] || {})[contentType];
      if (!ext) throw invalid([{ key: "contentType", error: `not allowed for a ${kind}` }]);
      const maxBytes = (await settings.get(SIZE_SETTING[kind])) * 1024;
      if (size > maxBytes) throw invalid([{ key: "size", error: `too large (limit ${Math.round(maxBytes / 1024)} KB)` }]);
      if (!r2.configured) throw new HttpError(503, "storage_not_configured", "File storage (R2) is not configured on this server.");
      const ttl = await settings.get("library.upload_url_ttl_s");
      const id = crypto.randomUUID(), key = `${kind}s/${id}.${ext}`;
      await db.query(`INSERT INTO assets (id, kind, r2_key, content_type, max_bytes, original_name, upload_expires_at) VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(secs => $7::int))`,
        [id, kind, key, contentType, maxBytes, filename ? String(filename).replace(/[^\w. -]/g, "_").slice(0, 100) : null, ttl]);
      await audit(db, { actorType: "admin", actorId: ctx.admin.id, action: "admin.asset.upload_url", targetType: "asset", targetId: id, meta: { kind, contentType, size } }, ctx);
      return { assetId: id, method: "PUT", url: r2.presignPut(key, contentType, ttl), headers: { "Content-Type": contentType }, maxBytes, expiresInSec: ttl };
    },
    async confirmUpload(assetId, ctx) {
      const a = await db.maybeOne("SELECT * FROM assets WHERE id = $1", [assetId]); if (!a || a.status === "deleted") throw notFound();
      if (a.status === "ready") return { ok: true, assetId, size: Number(a.size_bytes) };
      const reject = async (why) => { try { await r2.remove(a.r2_key); } catch (e) { /* swept later */ } await db.query("UPDATE assets SET status = 'deleted', deleted_at = now() WHERE id = $1 AND status = 'pending'", [assetId]); await audit(db, { actorType: "admin", actorId: ctx.admin.id, action: "admin.asset.rejected", outcome: "failure", targetType: "asset", targetId: assetId, meta: { why } }, ctx); throw new HttpError(422, "upload_rejected", why); };
      let h; try { h = await r2.head(a.r2_key); } catch (e) { throw new HttpError(502, "storage_error", "Couldn't reach file storage. Try again."); }
      if (!h.exists) throw new HttpError(409, "not_uploaded", "The file hasn't arrived in storage yet.");
      if (h.size < 1 || h.size > Number(a.max_bytes)) return reject("The uploaded file is empty or larger than allowed.");
      if (String(h.contentType).split(";")[0].trim().toLowerCase() !== a.content_type) return reject("The uploaded file's type doesn't match what was declared.");
      let head; try { head = await r2.peek(a.r2_key, 16); } catch (e) { throw new HttpError(502, "storage_error", "Couldn't reach file storage. Try again."); }
      if (!sniffOk(a.content_type, head)) return reject("The file's contents don't match its type.");
      await db.query("UPDATE assets SET status = 'ready', size_bytes = $2, confirmed_at = now() WHERE id = $1 AND status = 'pending'", [assetId, h.size]);
      await audit(db, { actorType: "admin", actorId: ctx.admin.id, action: "admin.asset.confirm", targetType: "asset", targetId: assetId, meta: { size: h.size } }, ctx);
      return { ok: true, assetId, size: h.size };
    },
    async attachImage(movieId, field, assetId, ctx) {          // field: 'poster' | 'banner'
      return db.tx(async (t) => {
        const m = await t.maybeOne("SELECT id, status FROM movies WHERE id = $1 FOR UPDATE", [movieId]); if (!m) throw notFound();
        if (assetId) { const a = await t.maybeOne("SELECT 1 AS x FROM assets WHERE id = $1 AND kind = $2 AND status = 'ready'", [assetId, field]); if (!a) throw invalid([{ key: "assetId", error: `must be a confirmed ${field} upload` }]); }
        else if (field === "poster" && m.status === "published") throw new HttpError(422, "needs_poster", "A published movie needs a poster.");
        await t.query(`UPDATE movies SET ${field}_asset_id = $2, version = version + 1, updated_at = now() WHERE id = $1`, [movieId, assetId]);
        await audit(t, { actorType: "admin", actorId: ctx.admin.id, action: `admin.movie.${field}`, targetType: "movie", targetId: movieId, meta: { assetId } }, ctx);
      });
    },
    async addSubtitle(movieId, { assetId, lang, label, isDefault }, ctx) {
      try {
        return await db.tx(async (t) => {
          const m = await t.maybeOne("SELECT id FROM movies WHERE id = $1 FOR UPDATE", [movieId]); if (!m) throw notFound();
          const a = await t.maybeOne("SELECT 1 AS x FROM assets WHERE id = $1 AND kind = 'subtitle' AND status = 'ready'", [assetId]); if (!a) throw invalid([{ key: "assetId", error: "must be a confirmed subtitle upload" }]);
          if (isDefault) await t.query("UPDATE movie_subtitles SET is_default = false WHERE movie_id = $1", [movieId]);
          const s = await t.one("INSERT INTO movie_subtitles (movie_id, asset_id, lang, label, is_default) VALUES ($1,$2,$3,$4,$5) RETURNING id", [movieId, assetId, lang, label, !!isDefault]);
          await t.query("UPDATE movies SET version = version + 1, updated_at = now() WHERE id = $1", [movieId]);
          await audit(t, { actorType: "admin", actorId: ctx.admin.id, action: "admin.movie.subtitle_add", targetType: "movie", targetId: movieId, meta: { lang } }, ctx);
          return s.id;
        });
      } catch (e) { if (e && e.code === "23505") throw new HttpError(409, "conflict", "This movie already has a subtitle for that language (or that file)."); throw e; }
    },
    async removeSubtitle(movieId, subId, ctx) {
      const r = await db.query("DELETE FROM movie_subtitles WHERE id = $1 AND movie_id = $2", [subId, movieId]); if (!r.rowCount) throw notFound();
      await db.query("UPDATE movies SET version = version + 1, updated_at = now() WHERE id = $1", [movieId]);
      await audit(db, { actorType: "admin", actorId: ctx.admin.id, action: "admin.movie.subtitle_remove", targetType: "movie", targetId: movieId }, ctx);
    },

    /* ---------------- public catalog (published movies only) ---------------- */
    async publicCatalog() {
      const rows = await db.rows(`SELECT ${MOVIE_COLS} FROM movies m WHERE m.status = 'published' ORDER BY m.featured DESC, m.sort_order, m.title`);
      const items = await present(rows, { withSubs: true });
      const genres = await db.rows("SELECT slug, name FROM genres g WHERE EXISTS (SELECT 1 FROM movie_genres mg JOIN movies m ON m.id = mg.movie_id WHERE mg.genre_id = g.id AND m.status = 'published') ORDER BY sort_order, name");
      return {
        genres,
        movies: items.map((m) => ({ id: m.id, slug: m.slug, title: m.title, description: m.description, year: m.year, runtimeMin: m.runtimeMin, ageRating: m.ageRating, featured: m.featured,
          genres: m.genres.map((g) => g.slug), source: m.source, posterUrl: m.posterUrl, bannerUrl: m.bannerUrl,
          subtitles: m.subtitles.map((s) => ({ lang: s.lang, label: s.label, default: s.isDefault, url: s.url })) })),
      };
    },

    /** Maintenance: drop uploads that never finished, and confirmed files nothing references anymore. */
    async sweepAssets() {
      let removed = 0, failed = 0;
      const stale = await db.rows(`SELECT id, r2_key FROM assets WHERE status = 'pending' AND upload_expires_at < now() - interval '15 minutes'
        UNION ALL SELECT a.id, a.r2_key FROM assets a WHERE a.status = 'ready' AND a.confirmed_at < now() - interval '1 day'
          AND NOT EXISTS (SELECT 1 FROM movies m WHERE m.poster_asset_id = a.id OR m.banner_asset_id = a.id)
          AND NOT EXISTS (SELECT 1 FROM movie_subtitles s WHERE s.asset_id = a.id) AND NOT EXISTS (SELECT 1 FROM premium_offerings o WHERE o.poster_asset_id = a.id) LIMIT 100`);
      for (const a of stale) {
        try { if (r2.configured) await r2.remove(a.r2_key); await db.query("UPDATE assets SET status = 'deleted', deleted_at = now() WHERE id = $1 AND status <> 'deleted'", [a.id]); removed++; }
        catch (e) { failed++; }
      }
      return { removed, failed };
    },
  };
}
module.exports = { createLibrary, sniffOk, normalizeSource, ASSET_TYPES };
