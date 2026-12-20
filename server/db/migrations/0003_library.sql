-- 0003_library: movie library metadata, genres, R2-backed assets (posters/banners/subtitles). Movie FILES stay on Google Drive
-- (or YouTube / a direct URL): this database stores only a reference to them.
CREATE TABLE genres (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug       text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 40),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  sort_order integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX genres_name_uq ON genres (lower(name));

-- Objects in Cloudflare R2. A row is created as 'pending' when an upload URL is issued; it becomes 'ready' only after the
-- server has confirmed (HEAD) that the object exists with the declared type and an allowed size.
CREATE TABLE assets (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text   NOT NULL CHECK (kind IN ('poster', 'banner', 'subtitle')),
  r2_key       text   NOT NULL UNIQUE CHECK (r2_key ~ '^(posters|banners|subtitles)/[0-9a-f-]{36}\.[a-z0-9]{2,5}$'),
  content_type text   NOT NULL,
  max_bytes    bigint NOT NULL CHECK (max_bytes > 0),
  size_bytes   bigint CHECK (size_bytes IS NULL OR size_bytes >= 0),
  status       text   NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'deleted')),
  original_name text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  upload_expires_at timestamptz NOT NULL,
  confirmed_at timestamptz,
  deleted_at   timestamptz,
  CONSTRAINT assets_ready_has_size CHECK (status <> 'ready' OR (size_bytes IS NOT NULL AND confirmed_at IS NOT NULL AND size_bytes <= max_bytes)),
  UNIQUE (id, kind)
);
CREATE INDEX assets_status_idx ON assets (status, created_at);

CREATE TABLE movies (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug         text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 80),
  title        text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  description  text NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
  year         smallint CHECK (year BETWEEN 1888 AND 2100),
  runtime_min  integer  CHECK (runtime_min BETWEEN 1 AND 1000),
  age_rating   text     CHECK (age_rating IS NULL OR length(age_rating) <= 12),
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  source_type  text NOT NULL CHECK (source_type IN ('gdrive', 'youtube', 'direct')),
  source_ref   text NOT NULL CHECK (length(source_ref) BETWEEN 1 AND 1000),
  featured     boolean NOT NULL DEFAULT false,
  sort_order   integer NOT NULL DEFAULT 0,
  poster_asset_id uuid,
  poster_kind  text GENERATED ALWAYS AS (CASE WHEN poster_asset_id IS NULL THEN NULL ELSE 'poster' END) STORED,
  banner_asset_id uuid,
  banner_kind  text GENERATED ALWAYS AS (CASE WHEN banner_asset_id IS NULL THEN NULL ELSE 'banner' END) STORED,
  version      integer NOT NULL DEFAULT 1 CHECK (version >= 1),     -- optimistic concurrency: updates must quote the version they read
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  -- a poster/banner row can only point at an asset OF THAT KIND (declarative). Assets are soft-deleted; the service detaches first.
  FOREIGN KEY (poster_asset_id, poster_kind) REFERENCES assets (id, kind),
  FOREIGN KEY (banner_asset_id, banner_kind) REFERENCES assets (id, kind),
  CONSTRAINT movies_published_at CHECK (status <> 'published' OR published_at IS NOT NULL),
  CONSTRAINT movies_source_shape CHECK (
    (source_type = 'gdrive'  AND source_ref ~ '^[A-Za-z0-9_-]{10,100}$') OR
    (source_type = 'youtube' AND source_ref ~ '^[A-Za-z0-9_-]{11}$') OR
    (source_type = 'direct'  AND source_ref ~ '^https://[^\s]+$'))
);
CREATE INDEX movies_listing_idx ON movies (status, sort_order, title);
CREATE INDEX movies_featured_idx ON movies (featured) WHERE featured AND status = 'published';

CREATE TABLE movie_genres (
  movie_id uuid    NOT NULL REFERENCES movies (id) ON DELETE CASCADE,
  genre_id integer NOT NULL REFERENCES genres (id) ON DELETE RESTRICT,
  PRIMARY KEY (movie_id, genre_id)
);
CREATE INDEX movie_genres_genre_idx ON movie_genres (genre_id);

CREATE TABLE movie_subtitles (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  movie_id   uuid NOT NULL REFERENCES movies (id) ON DELETE CASCADE,
  asset_id   uuid NOT NULL UNIQUE,
  asset_kind text GENERATED ALWAYS AS ('subtitle') STORED,
  lang       text NOT NULL CHECK (lang ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$'),
  label      text NOT NULL CHECK (length(label) BETWEEN 1 AND 40),
  is_default boolean NOT NULL DEFAULT false,
  FOREIGN KEY (asset_id, asset_kind) REFERENCES assets (id, kind) ON DELETE RESTRICT,
  UNIQUE (movie_id, lang)
);
CREATE UNIQUE INDEX movie_subtitles_one_default ON movie_subtitles (movie_id) WHERE is_default;
