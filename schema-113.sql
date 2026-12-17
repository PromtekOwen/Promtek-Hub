CREATE TABLE IF NOT EXISTS wip_progress_log (id INTEGER PRIMARY KEY AUTOINCREMENT, issue_id TEXT NOT NULL, issue_key TEXT, day TEXT NOT NULL, before REAL, after REAL);
CREATE INDEX IF NOT EXISTS wip_progress_log_day ON wip_progress_log (day);
ALTER TABLE job_meta ADD COLUMN drive_link TEXT;
ALTER TABLE job_meta ADD COLUMN drive_by TEXT;
