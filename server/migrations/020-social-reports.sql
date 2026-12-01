CREATE TABLE social_reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES square_posts(id) ON DELETE CASCADE,
  comment_id TEXT REFERENCES square_comments(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  reviewed_at TEXT
) STRICT;
CREATE UNIQUE INDEX social_report_post_once ON social_reports(reporter_id,post_id) WHERE comment_id IS NULL;
CREATE UNIQUE INDEX social_report_comment_once ON social_reports(reporter_id,comment_id) WHERE comment_id IS NOT NULL;
CREATE INDEX social_report_post ON social_reports(post_id);
CREATE INDEX social_report_comment ON social_reports(comment_id);
CREATE INDEX social_report_queue ON social_reports(created_at,id) WHERE reviewed_at IS NULL;

-- A review decision outlives the content it removes. No copy of the reported text is retained.
CREATE TABLE social_review_actions (
  id TEXT PRIMARY KEY,
  moderator_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('post','comment')),
  target_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('remove','dismiss')),
  reviewed_at TEXT NOT NULL
) STRICT;
