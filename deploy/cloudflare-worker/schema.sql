CREATE TABLE IF NOT EXISTS edge_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  colo TEXT NOT NULL,
  route_kind TEXT NOT NULL,
  status INTEGER NOT NULL,
  latency_ms INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_edge_events_created_at ON edge_events(created_at DESC);
