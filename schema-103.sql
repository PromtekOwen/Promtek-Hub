CREATE TABLE IF NOT EXISTS stock_print_jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, labels TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, kind TEXT, status TEXT NOT NULL DEFAULT 'queued', requested_by TEXT, requested_name TEXT, created_at TEXT NOT NULL, claimed_at TEXT, done_at TEXT, error TEXT);
CREATE INDEX IF NOT EXISTS idx_stock_print_jobs_status ON stock_print_jobs(status, id);
