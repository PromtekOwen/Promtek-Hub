CREATE TABLE IF NOT EXISTS content_files (id TEXT PRIMARY KEY, name TEXT NOT NULL, mime TEXT, parent_id TEXT, folder INTEGER NOT NULL DEFAULT 0, size INTEGER, created_at TEXT, modified_at TEXT, added_by TEXT, description TEXT, thumb TEXT, link TEXT, target_id TEXT, seen_at TEXT);
CREATE INDEX IF NOT EXISTS content_files_parent ON content_files (parent_id);
CREATE TABLE IF NOT EXISTS content_tags (file_id TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY (file_id, tag));
CREATE INDEX IF NOT EXISTS content_tags_tag ON content_tags (tag);
CREATE TABLE IF NOT EXISTS content_covers (folder_id TEXT PRIMARY KEY, file_id TEXT NOT NULL, set_by TEXT, set_at TEXT);
