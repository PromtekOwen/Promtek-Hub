CREATE TABLE IF NOT EXISTS quote_jira_moves (number TEXT PRIMARY KEY, due_at TEXT, attempts INTEGER NOT NULL DEFAULT 0, error TEXT, target TEXT, last_note TEXT, moved_at TEXT, updated_at TEXT);
