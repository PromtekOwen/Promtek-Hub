ALTER TABLE customer_handover ADD COLUMN data TEXT;
CREATE TABLE IF NOT EXISTS customer_logos (project_key TEXT PRIMARY KEY, mime TEXT NOT NULL, size INTEGER, data BLOB NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL);
