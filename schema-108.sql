CREATE TABLE IF NOT EXISTS trainingdocs_files (id TEXT PRIMARY KEY, name TEXT NOT NULL, mime TEXT, parent_id TEXT, folder INTEGER NOT NULL DEFAULT 0, size INTEGER, created_at TEXT, modified_at TEXT, added_by TEXT, description TEXT, thumb TEXT, link TEXT, target_id TEXT, seen_at TEXT);
CREATE INDEX IF NOT EXISTS trainingdocs_files_parent ON trainingdocs_files (parent_id);
CREATE TABLE IF NOT EXISTS trainingdocs_tags (file_id TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY (file_id, tag));
CREATE INDEX IF NOT EXISTS trainingdocs_tags_tag ON trainingdocs_tags (tag);
CREATE TABLE IF NOT EXISTS trainingdocs_covers (folder_id TEXT PRIMARY KEY, file_id TEXT NOT NULL, set_by TEXT, set_at TEXT);
CREATE TABLE IF NOT EXISTS trainingdocs_suggestions (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, mime TEXT, size INTEGER NOT NULL, folder_id TEXT NOT NULL, description TEXT, tags TEXT, parts INTEGER NOT NULL DEFAULT 0, account_id TEXT, by_name TEXT, created_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'waiting', decided_by TEXT, decided_at TEXT, reason TEXT, drive_id TEXT);
CREATE INDEX IF NOT EXISTS trainingdocs_suggestions_status ON trainingdocs_suggestions (status);
CREATE TABLE IF NOT EXISTS trainingdocs_parts (suggestion_id INTEGER NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (suggestion_id, part));
