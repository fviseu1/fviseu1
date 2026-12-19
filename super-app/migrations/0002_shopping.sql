-- Shopping list: things to buy (groceries, home, gifts, wishlist).
CREATE TABLE shopping (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item TEXT NOT NULL,
  qty TEXT,
  list TEXT,                -- mercado, casa, farmácia, presente, roupa, desejo...
  store TEXT,
  price REAL,
  currency TEXT,
  link TEXT,
  for_whom TEXT,
  needed_by TEXT,
  bought INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  source TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX shopping_bought ON shopping(bought);
