ALTER TABLE square_posts ADD COLUMN audience TEXT NOT NULL DEFAULT 'square'
  CHECK (audience IN ('square', 'friends'));
DROP INDEX square_feed;
CREATE INDEX square_feed ON square_posts(audience, created_at DESC, id);
DROP INDEX square_author;
CREATE INDEX square_author ON square_posts(owner_id, audience, created_at DESC, id);
