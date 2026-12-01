CREATE TABLE personal_checkins (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  local_date TEXT NOT NULL,
  timezone TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  streak INTEGER NOT NULL CHECK(streak >= 1),
  PRIMARY KEY(owner_id, local_date)
) STRICT;

CREATE TABLE knowledge_documents (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  source TEXT NOT NULL,
  text TEXT NOT NULL,
  local_date TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  UNIQUE(owner_id, content_hash)
) STRICT;
CREATE INDEX knowledge_import_page ON knowledge_documents(owner_id, imported_at DESC, id DESC);
CREATE INDEX knowledge_by_date ON knowledge_documents(owner_id, local_date);
