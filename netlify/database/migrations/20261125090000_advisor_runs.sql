-- Investment advisor team runs: each step (research, analysts, lead) is saved as it finishes.
CREATE TABLE advisor_runs (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  input JSONB NOT NULL,
  result JSONB NOT NULL DEFAULT '{}'::jsonb,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX advisor_runs_created_idx ON advisor_runs (created_at DESC);
