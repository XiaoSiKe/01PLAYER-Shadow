CREATE TABLE shadow_preferences (
  owner_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision > 0),
  settings TEXT NOT NULL CHECK(json_valid(settings))
) STRICT;
