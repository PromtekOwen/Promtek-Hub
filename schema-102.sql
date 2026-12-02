ALTER TABLE stock_locations ADD COLUMN place TEXT;
ALTER TABLE stock_locations ADD COLUMN kind TEXT NOT NULL DEFAULT 'shelf';
ALTER TABLE stock_locations ADD COLUMN bin_item INTEGER;
