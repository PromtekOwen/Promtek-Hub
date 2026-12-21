CREATE TABLE IF NOT EXISTS job_files (attachment_id TEXT PRIMARY KEY, issue_key TEXT NOT NULL, category_key TEXT, epic_key TEXT, project_key TEXT NOT NULL, file_name TEXT, mime TEXT, size INTEGER, created_at TEXT, author TEXT, doc_type TEXT, set_by TEXT, set_at TEXT, seen_at TEXT, gone INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS job_files_project ON job_files (project_key, gone);
CREATE INDEX IF NOT EXISTS job_files_epic ON job_files (epic_key);
CREATE INDEX IF NOT EXISTS job_files_category ON job_files (category_key);
