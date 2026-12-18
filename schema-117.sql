CREATE TABLE IF NOT EXISTS job_status_log (id INTEGER PRIMARY KEY AUTOINCREMENT, epic_key TEXT NOT NULL, at TEXT NOT NULL, from_status TEXT, to_status TEXT);
CREATE INDEX IF NOT EXISTS job_status_log_epic ON job_status_log (epic_key);
ALTER TABLE job_children ADD COLUMN status_cat TEXT;
ALTER TABLE job_children ADD COLUMN cat_at TEXT;
