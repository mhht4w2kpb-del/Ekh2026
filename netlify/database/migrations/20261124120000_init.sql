-- Single-owner budget app. Each row is one record so devices never overwrite each other.
CREATE SEQUENCE change_seq;

CREATE TABLE owner (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  key_hash TEXT NOT NULL,
  recovery_hash TEXT NOT NULL,
  inbox_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE settings (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  data JSONB NOT NULL,
  updated_at BIGINT NOT NULL,
  seq BIGINT NOT NULL
);

CREATE TABLE transactions (
  id TEXT PRIMARY KEY,
  data JSONB,
  updated_at BIGINT NOT NULL,
  deleted BOOLEAN NOT NULL DEFAULT FALSE,
  seq BIGINT NOT NULL,
  fingerprint TEXT UNIQUE
);
CREATE INDEX transactions_seq_idx ON transactions (seq);

-- Bank messages that looked like a transaction but could not be read automatically.
CREATE TABLE pending_messages (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE assistant_usage (
  day DATE PRIMARY KEY,
  calls INTEGER NOT NULL DEFAULT 0
);
