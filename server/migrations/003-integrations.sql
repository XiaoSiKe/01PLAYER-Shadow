CREATE TABLE player_settings (
  owner_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  avatar TEXT NOT NULL DEFAULT '{}',
  preferences TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>0)
) STRICT;
CREATE TABLE model_settings (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  base_url TEXT NOT NULL, model TEXT NOT NULL, secret TEXT NOT NULL
) STRICT;
CREATE TABLE hevy_connections (
  owner_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  source_account TEXT NOT NULL, secret TEXT NOT NULL,
  last_success TEXT, revision TEXT NOT NULL
) STRICT;
