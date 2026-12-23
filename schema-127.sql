CREATE TABLE IF NOT EXISTS worklog_marks (worklog_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, modifier TEXT, bonus REAL, bonus_status TEXT, decided_by TEXT, decided_at TEXT, decline_note TEXT, not_work_hours INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_worklog_marks_status ON worklog_marks(bonus_status);
CREATE INDEX IF NOT EXISTS idx_worklog_marks_account ON worklog_marks(account_id);
CREATE TABLE IF NOT EXISTS mes_note_sections (version_id TEXT NOT NULL, heading TEXT NOT NULL, title TEXT, intro TEXT, additional TEXT, item_order TEXT, position INTEGER, updated_by TEXT, updated_at TEXT, PRIMARY KEY (version_id, heading));
