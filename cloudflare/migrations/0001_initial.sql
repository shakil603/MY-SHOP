CREATE TABLE IF NOT EXISTS store_records (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('product', 'banner', 'message')),
  created_at TEXT NOT NULL,
  payload TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS store_records_kind_created
  ON store_records(kind, created_at DESC);
