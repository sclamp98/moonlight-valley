-- 0005_ads: advertising providers and server-verified rewarded-ad sessions.
-- A reward is only ever granted by the server: the client asks for an ad session (nonce), the ad provider calls back with a
-- signature, the server verifies signature + freshness + minimum watch time and flips the session to 'completed' exactly once.
CREATE TABLE ad_providers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug       text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 40),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  kind       text NOT NULL CHECK (kind IN ('test', 'ssv_hmac')),
  enabled    boolean NOT NULL DEFAULT false,
  config     jsonb NOT NULL DEFAULT '{}'::jsonb,      -- non-secret settings (placement ids, min watch seconds, …)
  secret_enc bytea,                                   -- sealed shared secret used to verify callbacks
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ad_sessions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id uuid NOT NULL REFERENCES reservations (id) ON DELETE CASCADE,
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  provider_id    uuid NOT NULL REFERENCES ad_providers (id) ON DELETE RESTRICT,
  nonce          text NOT NULL UNIQUE CHECK (length(nonce) >= 24),
  state          text NOT NULL DEFAULT 'issued' CHECK (state IN ('issued', 'started', 'completed', 'failed', 'expired', 'rejected')),
  issued_at      timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  started_at     timestamptz,
  completed_at   timestamptz,
  min_watch_s    integer NOT NULL DEFAULT 5 CHECK (min_watch_s BETWEEN 0 AND 300),
  provider_txn   text,
  failure_reason text,
  CONSTRAINT ad_completed_stamp CHECK (state <> 'completed' OR (completed_at IS NOT NULL AND started_at IS NOT NULL))
);
-- replay protection: a provider transaction id can reward at most once, ever
CREATE UNIQUE INDEX ad_sessions_txn_uq ON ad_sessions (provider_id, provider_txn) WHERE provider_txn IS NOT NULL;
CREATE INDEX ad_sessions_res_idx ON ad_sessions (reservation_id, issued_at);
CREATE INDEX ad_sessions_state_idx ON ad_sessions (state, expires_at);
