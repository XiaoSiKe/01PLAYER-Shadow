ALTER TABLE feishu_connections
ADD COLUMN write_access INTEGER NOT NULL DEFAULT 0 CHECK(write_access IN (0,1));

CREATE TABLE feishu_notebooks (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  space_id TEXT NOT NULL,
  parent_token TEXT NOT NULL,
  node_token TEXT,
  rejected_attempt TEXT,
  PRIMARY KEY(owner_id,space_id,parent_token)
) STRICT;

CREATE TABLE feishu_publications (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  space_id TEXT NOT NULL,
  node_token TEXT NOT NULL,
  note_id TEXT NOT NULL REFERENCES knowledge_documents(id) ON DELETE CASCADE,
  note_hash TEXT NOT NULL,
  client_token TEXT NOT NULL,
  revision INTEGER NOT NULL,
  block_id TEXT,
  published_at TEXT,
  PRIMARY KEY(owner_id,space_id,node_token,note_id,note_hash)
) STRICT;
