ALTER TABLE quotes ADD COLUMN spares INTEGER;
ALTER TABLE quote_lines ADD COLUMN options TEXT;
CREATE TABLE IF NOT EXISTS supplier_prices (part_key TEXT PRIMARY KEY, supplier TEXT, status TEXT, price REAL, detail TEXT, how TEXT, url TEXT, checked_at TEXT, found_at TEXT);
CREATE TABLE IF NOT EXISTS supplier_pages (part_key TEXT PRIMARY KEY, url TEXT NOT NULL, updated_by TEXT, updated_at TEXT);
