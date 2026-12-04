CREATE TABLE player_memberships (
  owner_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  plan TEXT NOT NULL CHECK (plan IN ('基础版','进阶版','互联版')),
  expires_ms INTEGER NOT NULL
) STRICT;
