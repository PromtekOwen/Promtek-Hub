ALTER TABLE wip_overrides ADD COLUMN currency TEXT;
CREATE TABLE IF NOT EXISTS job_meta (epic_key TEXT PRIMARY KEY, team TEXT, summary TEXT, customer TEXT, status TEXT, status_cat TEXT, read_at TEXT, drive_checked_at TEXT);
