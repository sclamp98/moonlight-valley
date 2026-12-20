-- 0004_premium: providers, authorization evidence, session pool (slots), offerings, reservations (waiting queue),
-- entitlements, partial-ad credits.
--
-- AUTHORIZATION RULE: a pool slot may only be ENABLED while it points at an APPROVED, unexpired authorization of an ACTIVE
-- provider. No cross-table CHECK is used (not portable/safe). Instead:
--   * same-table CHECK  (enabled slot must reference an authorization),
--   * composite FK      (authorization must belong to the slot's own provider),
--   * triggers          (authorization approved + in date, provider active, per-authorization concurrency limit; and the
--                        reverse direction: revoking/expiring an authorization or retiring a provider disables its slots),
--   * the service transaction (server/services/premium.js) which also ends reservations that lose their slot.
CREATE TABLE providers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 40),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  kind        text NOT NULL CHECK (kind IN ('landing', 'test')),
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'suspended', 'retired')),
  landing_url text CHECK (landing_url IS NULL OR landing_url ~ '^https://[^\s]+$'),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  config      jsonb NOT NULL DEFAULT '{}'::jsonb,
  secret_enc  bytea,                                   -- AES-256-GCM sealed API credential (never returned by the API)
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT providers_active_has_landing CHECK (status <> 'active' OR kind = 'test' OR landing_url IS NOT NULL)
);

CREATE TABLE provider_authorizations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id    uuid NOT NULL REFERENCES providers (id) ON DELETE RESTRICT,
  basis          text NOT NULL CHECK (basis IN ('license_agreement', 'partner_api', 'owned_content', 'written_permission')),
  reference      text NOT NULL CHECK (length(btrim(reference)) BETWEEN 3 AND 500),   -- contract number / permission note
  max_concurrent integer NOT NULL CHECK (max_concurrent BETWEEN 1 AND 1000),
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'revoked')),
  valid_from     timestamptz NOT NULL DEFAULT now(),
  valid_until    timestamptz,
  approved_at    timestamptz,
  revoked_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, provider_id),
  CONSTRAINT auth_dates CHECK (valid_until IS NULL OR valid_until > valid_from),
  CONSTRAINT auth_approved_stamp CHECK (status <> 'approved' OR approved_at IS NOT NULL),
  CONSTRAINT auth_revoked_stamp CHECK (status <> 'revoked' OR revoked_at IS NOT NULL)
);

CREATE TABLE premium_slots (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label            text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 60),
  provider_id      uuid NOT NULL REFERENCES providers (id) ON DELETE RESTRICT,
  authorization_id uuid,
  state            text NOT NULL DEFAULT 'disabled' CHECK (state IN ('disabled', 'enabled')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (authorization_id, provider_id) REFERENCES provider_authorizations (id, provider_id) ON DELETE RESTRICT,
  CONSTRAINT slot_enabled_needs_authorization CHECK (state = 'disabled' OR authorization_id IS NOT NULL),
  UNIQUE (provider_id, label)
);

CREATE FUNCTION mv_slot_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a provider_authorizations%ROWTYPE; p providers%ROWTYPE; n integer;
BEGIN
  IF NEW.state <> 'enabled' THEN RETURN NEW; END IF;
  SELECT * INTO a FROM provider_authorizations WHERE id = NEW.authorization_id AND provider_id = NEW.provider_id;
  IF NOT FOUND OR a.status <> 'approved' OR a.valid_from > now() OR (a.valid_until IS NOT NULL AND a.valid_until <= now()) THEN
    RAISE EXCEPTION 'slot cannot be enabled: its authorization is not approved and in date' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO p FROM providers WHERE id = NEW.provider_id;
  IF p.status <> 'active' THEN RAISE EXCEPTION 'slot cannot be enabled: provider is not active' USING ERRCODE = 'check_violation'; END IF;
  SELECT count(*) INTO n FROM premium_slots WHERE authorization_id = NEW.authorization_id AND state = 'enabled' AND id <> NEW.id;
  IF n + 1 > a.max_concurrent THEN RAISE EXCEPTION 'slot cannot be enabled: authorization allows only % concurrent slots', a.max_concurrent USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER premium_slots_check BEFORE INSERT OR UPDATE ON premium_slots FOR EACH ROW EXECUTE FUNCTION mv_slot_check();

-- reverse direction: losing the authorization (or the provider) disables its slots
CREATE FUNCTION mv_auth_cascade() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'approved' OR (NEW.valid_until IS NOT NULL AND NEW.valid_until <= now()) THEN
    UPDATE premium_slots SET state = 'disabled', updated_at = now() WHERE authorization_id = NEW.id AND state = 'enabled';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER provider_auth_cascade AFTER UPDATE ON provider_authorizations FOR EACH ROW EXECUTE FUNCTION mv_auth_cascade();

CREATE FUNCTION mv_provider_cascade() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'active' THEN UPDATE premium_slots SET state = 'disabled', updated_at = now() WHERE provider_id = NEW.id AND state = 'enabled'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER providers_cascade AFTER UPDATE OF status ON providers FOR EACH ROW EXECUTE FUNCTION mv_provider_cascade();

-- what the player sees under "Premium Content"
CREATE TABLE premium_offerings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id uuid NOT NULL REFERENCES providers (id) ON DELETE CASCADE,
  title       text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  landing_url text CHECK (landing_url IS NULL OR landing_url ~ '^https://[^\s]+$'),
  poster_asset_id uuid,
  poster_kind text GENERATED ALWAYS AS (CASE WHEN poster_asset_id IS NULL THEN NULL ELSE 'poster' END) STORED,
  active      boolean NOT NULL DEFAULT true,
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (poster_asset_id, poster_kind) REFERENCES assets (id, kind)
);

-- Reservation lifecycle:  waiting -> offered -> reserved -> active -> ended      (join with a free slot skips 'offered')
-- All transitions happen inside services/premium.js under one advisory lock; the constraints below make an illegal row unstorable.
CREATE TABLE reservations (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  state              text NOT NULL CHECK (state IN ('waiting', 'offered', 'reserved', 'active', 'ended')),
  queue_seq          bigint GENERATED ALWAYS AS IDENTITY,
  slot_id            uuid REFERENCES premium_slots (id) ON DELETE RESTRICT,
  enqueued_at        timestamptz NOT NULL DEFAULT now(),
  offered_at         timestamptz,
  offer_expires_at   timestamptz,
  reserved_at        timestamptz,
  reserve_expires_at timestamptz,
  activated_at       timestamptz,
  ends_at            timestamptz,
  ended_at           timestamptz,
  end_reason         text CHECK (end_reason IS NULL OR end_reason IN ('completed', 'user_left', 'offer_expired', 'reserve_expired', 'abandoned', 'ad_failures', 'admin', 'slot_lost', 'user_suspended')),
  ads_verified       integer NOT NULL DEFAULT 0 CHECK (ads_verified >= 0),
  ad_attempts        integer NOT NULL DEFAULT 0 CHECK (ad_attempts >= 0),
  ad_failures_consecutive integer NOT NULL DEFAULT 0 CHECK (ad_failures_consecutive >= 0),
  last_heartbeat_at  timestamptz NOT NULL DEFAULT now(),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT res_waiting  CHECK (state <> 'waiting'  OR slot_id IS NULL),
  CONSTRAINT res_offered  CHECK (state <> 'offered'  OR (slot_id IS NOT NULL AND offered_at IS NOT NULL AND offer_expires_at IS NOT NULL)),
  CONSTRAINT res_reserved CHECK (state <> 'reserved' OR (slot_id IS NOT NULL AND reserved_at IS NOT NULL AND reserve_expires_at IS NOT NULL)),
  CONSTRAINT res_active   CHECK (state <> 'active'   OR (slot_id IS NOT NULL AND activated_at IS NOT NULL AND ends_at IS NOT NULL)),
  CONSTRAINT res_ended    CHECK (state <> 'ended'    OR (ended_at IS NOT NULL AND end_reason IS NOT NULL))
);
CREATE UNIQUE INDEX reservations_one_open_per_user ON reservations (user_id) WHERE state <> 'ended';
CREATE UNIQUE INDEX reservations_one_open_per_slot ON reservations (slot_id) WHERE state IN ('offered', 'reserved', 'active');
CREATE INDEX reservations_queue_idx ON reservations (queue_seq) WHERE state = 'waiting';
CREATE INDEX reservations_state_idx ON reservations (state, updated_at);
CREATE INDEX reservations_user_hist_idx ON reservations (user_id, created_at DESC);

CREATE TABLE entitlements (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id uuid NOT NULL UNIQUE REFERENCES reservations (id) ON DELETE CASCADE,
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  slot_id        uuid NOT NULL REFERENCES premium_slots (id) ON DELETE RESTRICT,
  token_hash     bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  starts_at      timestamptz NOT NULL DEFAULT now(),
  ends_at        timestamptz NOT NULL,
  revoked_at     timestamptz,
  revoked_reason text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ent_window CHECK (ends_at > starts_at)
);
CREATE INDEX entitlements_user_idx ON entitlements (user_id, ends_at DESC);

-- verified ads from an interrupted reservation, carried to the user's next one (setting premium.carry_partial_ads)
CREATE TABLE user_ad_credits (
  user_id    uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  ads        integer NOT NULL CHECK (ads > 0),
  expires_at timestamptz NOT NULL
);
