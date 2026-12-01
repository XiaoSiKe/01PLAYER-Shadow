ALTER TABLE square_posts ADD COLUMN like_count INTEGER NOT NULL DEFAULT 0 CHECK(like_count >= 0);
ALTER TABLE square_posts ADD COLUMN comment_count INTEGER NOT NULL DEFAULT 0 CHECK(comment_count >= 0);

CREATE TABLE square_likes (
  post_id TEXT NOT NULL REFERENCES square_posts(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY(post_id, owner_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX square_likes_owner ON square_likes(owner_id);

CREATE TABLE square_comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES square_posts(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 300),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX square_comments_thread ON square_comments(post_id, created_at DESC, id);
CREATE INDEX square_comments_owner ON square_comments(owner_id);

CREATE TRIGGER square_like_added AFTER INSERT ON square_likes BEGIN
  UPDATE square_posts SET like_count=like_count+1 WHERE id=NEW.post_id;
END;
CREATE TRIGGER square_like_removed AFTER DELETE ON square_likes BEGIN
  UPDATE square_posts SET like_count=like_count-1 WHERE id=OLD.post_id;
END;
CREATE TRIGGER square_comment_added AFTER INSERT ON square_comments BEGIN
  UPDATE square_posts SET comment_count=comment_count+1 WHERE id=NEW.post_id;
END;
CREATE TRIGGER square_comment_removed AFTER DELETE ON square_comments BEGIN
  UPDATE square_posts SET comment_count=comment_count-1 WHERE id=OLD.post_id;
END;
