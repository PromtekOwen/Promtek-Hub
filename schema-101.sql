ALTER TABLE stock_locations ADD COLUMN full INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stock_locations ADD COLUMN full_at TEXT;
ALTER TABLE stock_locations ADD COLUMN full_by TEXT;
ALTER TABLE stock_items ADD COLUMN sellable INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stock_items ADD COLUMN sell_price REAL;
ALTER TABLE stock_items ADD COLUMN quoter_id TEXT;
ALTER TABLE stock_items ADD COLUMN quoter_error TEXT;
CREATE INDEX IF NOT EXISTS idx_stock_items_quoter ON stock_items(quoter_id);
