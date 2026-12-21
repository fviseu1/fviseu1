-- Daily recovery, strain and sleep (from the watch/ring app, sent by Muse). One row per day.
CREATE TABLE IF NOT EXISTS health (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  recovery REAL,
  strain REAL,
  sleep_hours REAL,
  sleep_performance REAL,
  hrv REAL,
  rhr REAL,
  notes TEXT,
  source TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS health_date ON health(date);
