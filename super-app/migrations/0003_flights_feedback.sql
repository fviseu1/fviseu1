-- Richer flight/hotel details on trip items.
ALTER TABLE trip_items ADD COLUMN airline TEXT;
ALTER TABLE trip_items ADD COLUMN flight_no TEXT;
ALTER TABLE trip_items ADD COLUMN origin TEXT;
ALTER TABLE trip_items ADD COLUMN destination TEXT;
ALTER TABLE trip_items ADD COLUMN seat TEXT;
ALTER TABLE trip_items ADD COLUMN terminal TEXT;
ALTER TABLE trip_items ADD COLUMN gate TEXT;
ALTER TABLE trip_items ADD COLUMN address TEXT;
ALTER TABLE trip_items ADD COLUMN cost REAL;
ALTER TABLE trip_items ADD COLUMN currency TEXT;

-- Feedback from the AIs (and errors logged automatically) for Claude to read and fix.
CREATE TABLE feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL DEFAULT 'note', -- error, missing, idea, note
  text TEXT NOT NULL,
  context TEXT,
  status TEXT NOT NULL DEFAULT 'open', -- open, done, wontfix
  reply TEXT,
  source TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX feedback_status ON feedback(status);

-- Orders in Compras: on the way and past purchases.
ALTER TABLE shopping ADD COLUMN status TEXT;      -- quero, pedido, a caminho, entregue, devolvido
ALTER TABLE shopping ADD COLUMN order_date TEXT;
ALTER TABLE shopping ADD COLUMN eta TEXT;
ALTER TABLE shopping ADD COLUMN delivered_at TEXT;
ALTER TABLE shopping ADD COLUMN order_no TEXT;
ALTER TABLE shopping ADD COLUMN tracking TEXT;
