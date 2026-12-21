CREATE TABLE IF NOT EXISTS archive_lists (project_key TEXT NOT NULL, kind TEXT NOT NULL, issue_id TEXT, issue_key TEXT NOT NULL, summary TEXT, found_at TEXT, PRIMARY KEY (project_key, kind));
CREATE TABLE IF NOT EXISTS archive_moves (run_id TEXT NOT NULL, issue_key TEXT NOT NULL, kind TEXT NOT NULL, project_key TEXT, from_key TEXT, to_key TEXT NOT NULL, status TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, error TEXT, PRIMARY KEY (run_id, issue_key));
CREATE INDEX IF NOT EXISTS archive_moves_status ON archive_moves (run_id, status);
