CREATE TABLE IF NOT EXISTS customer_handover (project_key TEXT NOT NULL, section TEXT NOT NULL, html TEXT, filled INTEGER NOT NULL DEFAULT 0, updated_by TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (project_key, section));
CREATE TABLE IF NOT EXISTS customer_handover_images (id INTEGER PRIMARY KEY AUTOINCREMENT, project_key TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER, data BLOB NOT NULL, created_by TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_customer_handover_images_key ON customer_handover_images(project_key);
CREATE TABLE IF NOT EXISTS customer_site_miles (site_id INTEGER PRIMARY KEY, address TEXT NOT NULL, miles REAL, how TEXT, error TEXT, at TEXT NOT NULL);
