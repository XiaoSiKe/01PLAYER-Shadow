CREATE TABLE whoop_connections (
  owner_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  generation TEXT NOT NULL,
  scopes TEXT NOT NULL,
  credentials TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  auto_sync INTEGER NOT NULL CHECK(auto_sync IN (0,1)),
  account_revision INTEGER NOT NULL,
  revoking INTEGER NOT NULL DEFAULT 0 CHECK(revoking IN (0,1)),
  allow_notice INTEGER NOT NULL DEFAULT 0 CHECK(allow_notice IN (0,1)),
  allow_model INTEGER NOT NULL DEFAULT 0 CHECK(allow_model IN (0,1)),
  allow_friends INTEGER NOT NULL DEFAULT 0 CHECK(allow_friends IN (0,1)),
  next_sync INTEGER NOT NULL DEFAULT 0,
  needs_auth INTEGER NOT NULL DEFAULT 0 CHECK(needs_auth IN (0,1)),
  last_error TEXT
) STRICT;
CREATE INDEX whoop_due ON whoop_connections(next_sync) WHERE auto_sync=1 AND revoking=0 AND needs_auth=0;
CREATE TABLE whoop_copies (
  owner_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  synced_at INTEGER NOT NULL,
  newest_at TEXT,
  newest_category TEXT,
  content TEXT NOT NULL
) STRICT;

CREATE TABLE whoop_previous_copies (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  synced_at INTEGER NOT NULL,
  content TEXT NOT NULL,
  PRIMARY KEY(owner_id,id)
) STRICT;
CREATE INDEX whoop_previous_by_owner ON whoop_previous_copies(owner_id,synced_at DESC,id);
