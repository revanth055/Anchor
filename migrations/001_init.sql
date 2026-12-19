-- Anchor durable workflow runtime schema

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  workflow TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN ('pending', 'running', 'sleeping', 'waiting', 'retrying', 'completed', 'failed', 'cancelled')
  ),
  input JSONB,
  output JSONB,
  error JSONB,
  cancel_requested BOOLEAN NOT NULL DEFAULT FALSE,
  lease_owner TEXT,
  lease_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_runs_status_created ON runs (status, created_at, id);
CREATE INDEX IF NOT EXISTS idx_runs_lease_until ON runs (lease_until) WHERE lease_until IS NOT NULL;

CREATE TABLE IF NOT EXISTS steps (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('step', 'sleep', 'wait_event')),
  status TEXT NOT NULL CHECK (
    status IN ('running', 'retrying', 'sleeping', 'waiting_event', 'completed', 'failed', 'cancelled')
  ),
  attempt INTEGER NOT NULL DEFAULT 1,
  max_attempts INTEGER NOT NULL DEFAULT 1,
  idempotency_key TEXT NOT NULL,
  result JSONB,
  error JSONB,
  started_at TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ,
  PRIMARY KEY (run_id, seq)
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  payload JSONB,
  received_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_events_unconsumed
  ON events (run_id, key, received_at)
  WHERE consumed_at IS NULL;

CREATE TABLE IF NOT EXISTS timers (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  wake_at TIMESTAMPTZ NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('sleep', 'retry', 'event_timeout')),
  step_seq INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_timers_wake_at ON timers (wake_at);
