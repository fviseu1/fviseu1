-- Fast lookup of an online order by its number, used to avoid adding the same order twice.
CREATE INDEX IF NOT EXISTS idx_shopping_order_no ON shopping (order_no);
