-- 0006_ops: analytics, job history and backup log.
CREATE TABLE analytics_events (
  id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts      timestamptz NOT NULL DEFAULT now(),
  type    text NOT NULL CHECK (type ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$' AND length(type) <= 60),
  user_id uuid,                                      -- intentionally no FK: history survives account deletion
  props   jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_column_size(props) <= 2048)
);
CREATE INDEX analytics_events_type_ts_idx ON analytics_events (type, ts);
CREATE INDEX analytics_events_ts_idx ON analytics_events (ts);

CREATE TABLE analytics_daily (
  day    date    NOT NULL,
  metric text    NOT NULL,
  dim    text    NOT NULL DEFAULT '',
  value  numeric NOT NULL,
  PRIMARY KEY (day, metric, dim)
);

CREATE TABLE job_runs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job         text NOT NULL,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  ok          boolean,
  result      jsonb,
  error       text
);
CREATE INDEX job_runs_job_idx ON job_runs (job, started_at DESC);

CREATE TABLE backup_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('backup', 'restore_test')),
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  ok          boolean,
  file_name   text,
  size_bytes  bigint,
  sha256      text,
  note        text
);
