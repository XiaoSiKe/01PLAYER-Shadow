CREATE TABLE square_posts (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 500),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX square_feed ON square_posts(created_at DESC, id);
CREATE INDEX square_author ON square_posts(owner_id);
