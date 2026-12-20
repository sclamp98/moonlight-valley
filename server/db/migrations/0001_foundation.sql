-- 0001_foundation: admin account + installation record, server-side admin sessions, audit log, settings, rate limits.
--
-- INTEGRITY MODEL (read this before editing):
--   "Exactly one administrator" is enforced in three layers, because no single SQL feature can say "exactly one":
--     1. UNIQUE INDEX on a constant  -> AT MOST one row in admin_users (a second INSERT fails).
--     2. installation (singleton row, admin_user_id NOT NULL -> admin_users ON DELETE RESTRICT)
--        -> once installed, the admin row cannot be deleted and the record that says "installed" always points at it.
--     3. Triggers forbid DELETE and TRUNCATE on admin_users / installation.
--   The remaining case, "installation never ran, so zero rows", cannot be forbidden declaratively. It is handled by
--   server/scripts/install.js (creates + verifies in one transaction) and by the API failing CLOSED at runtime
--   (server/install-state.js) when the admin count is not exactly 1 or the installation record is missing.
--   A database superuser/owner can still disable triggers; the application must connect with a limited role.

CREATE FUNCTION mv_forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: %', TG_OP, TG_TABLE_NAME, COALESCE(TG_ARGV[0], 'protected table')
    USING ERRCODE = 'restrict_violation';
END $$;

-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE admin_users (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email              text        NOT NULL,
  password_hash      text        NOT NULL,
  failed_login_count integer     NOT NULL DEFAULT 0 CHECK (failed_login_count >= 0),
  locked_until       timestamptz,
  last_login_at      timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT admin_users_email_shape CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254 AND position('@' IN email) > 1),
  CONSTRAINT admin_users_hash_scheme CHECK (password_hash ~ '^(\$argon2id\$|scrypt\$|legacy-scrypt\$)')
);
CREATE UNIQUE INDEX admin_users_single_row ON admin_users ((true));
CREATE TRIGGER admin_users_no_delete   BEFORE DELETE   ON admin_users FOR EACH ROW       EXECUTE FUNCTION mv_forbid_change('the administrator account cannot be deleted (rotate its credentials instead)');
CREATE TRIGGER admin_users_no_truncate BEFORE TRUNCATE ON admin_users FOR EACH STATEMENT EXECUTE FUNCTION mv_forbid_change('the administrator account cannot be truncated');

CREATE TABLE installation (
  singleton      boolean     PRIMARY KEY DEFAULT true CHECK (singleton),
  admin_user_id  uuid        NOT NULL UNIQUE REFERENCES admin_users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  schema_version text        NOT NULL,
  installed_at   timestamptz NOT NULL DEFAULT now(),
  installed_by   text        NOT NULL DEFAULT 'install-script'
);
CREATE TRIGGER installation_no_delete   BEFORE DELETE   ON installation FOR EACH ROW       EXECUTE FUNCTION mv_forbid_change('the installation record cannot be deleted');
CREATE TRIGGER installation_no_truncate BEFORE TRUNCATE ON installation FOR EACH STATEMENT EXECUTE FUNCTION mv_forbid_change('the installation record cannot be truncated');

CREATE FUNCTION mv_installation_pin_admin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.admin_user_id IS DISTINCT FROM OLD.admin_user_id THEN
    RAISE EXCEPTION 'installation.admin_user_id cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER installation_pin_admin BEFORE UPDATE ON installation FOR EACH ROW EXECUTE FUNCTION mv_installation_pin_admin();

-- ---------------------------------------------------------------------------------------------------------------
-- Server-side, revocable admin sessions. The cookie carries a random token; only its SHA-256 is stored here.
CREATE TABLE admin_sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id   uuid        NOT NULL REFERENCES admin_users (id) ON DELETE RESTRICT,
  token_hash      bytea       NOT NULL UNIQUE,
  csrf_token      text        NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,       -- absolute lifetime
  idle_expires_at timestamptz NOT NULL,       -- sliding idle timeout
  ip_hash         text,
  user_agent      text,
  revoked_at      timestamptz,
  revoked_reason  text,
  CONSTRAINT admin_sessions_token_len CHECK (octet_length(token_hash) = 32)
);
CREATE INDEX admin_sessions_active_idx ON admin_sessions (admin_user_id, created_at) WHERE revoked_at IS NULL;
CREATE INDEX admin_sessions_expiry_idx ON admin_sessions (expires_at);

-- ---------------------------------------------------------------------------------------------------------------
-- Append-only audit log. UPDATE and TRUNCATE are always refused; DELETE only inside a retention job that sets
-- `SET LOCAL mv.audit_purge = 'on'`. Raw IPs are never stored: ip_hash is a keyed hash.
CREATE TABLE audit_logs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  actor_type  text        NOT NULL CHECK (actor_type IN ('admin', 'user', 'system')),
  actor_id    text,
  action      text        NOT NULL CHECK (action ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  outcome     text        NOT NULL CHECK (outcome IN ('success', 'failure', 'denied')),
  target_type text,
  target_id   text,
  ip_hash     text,
  user_agent  text,
  request_id  text,
  meta        jsonb       NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX audit_logs_at_idx     ON audit_logs (at DESC, id DESC);
CREATE INDEX audit_logs_action_idx ON audit_logs (action, at DESC);
CREATE INDEX audit_logs_actor_idx  ON audit_logs (actor_type, actor_id, at DESC);

CREATE FUNCTION mv_audit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('mv.audit_purge', true) = 'on' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'audit_logs is append-only (% refused)', TG_OP USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER audit_logs_guard_rows     BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW       EXECUTE FUNCTION mv_audit_guard();
CREATE TRIGGER audit_logs_guard_truncate BEFORE TRUNCATE         ON audit_logs FOR EACH STATEMENT EXECUTE FUNCTION mv_audit_guard();

-- ---------------------------------------------------------------------------------------------------------------
-- Settings: only OVERRIDES are stored. Defaults and validation live in server/services/settings.js, so adding a
-- setting never needs a migration and a missing row simply means "use the default".
CREATE TABLE system_settings (
  key        text        PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  value      jsonb       NOT NULL,
  version    integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text
);

-- ---------------------------------------------------------------------------------------------------------------
-- Fixed-window rate limiter shared by every server instance (serverless instances do not share memory).
CREATE TABLE rate_limits (
  key          text        PRIMARY KEY,
  window_start timestamptz NOT NULL,
  hits         integer     NOT NULL CHECK (hits >= 0),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX rate_limits_updated_idx ON rate_limits (updated_at);
