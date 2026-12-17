CREATE TABLE IF NOT EXISTS job_children (issue_id TEXT PRIMARY KEY, epic_key TEXT NOT NULL, epic_id TEXT, created TEXT, done_at TEXT);
CREATE INDEX IF NOT EXISTS job_children_epic ON job_children (epic_key);
CREATE INDEX IF NOT EXISTS job_children_epic_id ON job_children (epic_id);
ALTER TABLE job_meta ADD COLUMN children_read_at TEXT;
