-- To-dos: "diario" (things for a given day, or repeating every day) and "geral" (open tasks).
CREATE TABLE todos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  notes TEXT,
  list TEXT NOT NULL DEFAULT 'geral',
  due TEXT,
  priority TEXT,
  repeat TEXT,
  done INTEGER NOT NULL DEFAULT 0,
  done_at TEXT,
  source TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX todos_open ON todos(done, list);
