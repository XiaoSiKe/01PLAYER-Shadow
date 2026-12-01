CREATE TABLE feishu_connections (
  owner_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  generation TEXT NOT NULL,
  token_cipher TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoking INTEGER NOT NULL DEFAULT 0 CHECK(revoking IN (0,1))
) STRICT;

CREATE TABLE feishu_documents (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  space_name TEXT NOT NULL,
  title TEXT NOT NULL,
  text_cipher TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  PRIMARY KEY(owner_id,id)
) STRICT;
CREATE INDEX feishu_documents_by_owner ON feishu_documents(owner_id,imported_at DESC,id);
