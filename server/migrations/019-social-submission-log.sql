CREATE TABLE social_submission_log (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('post','comment','report')),
  digest TEXT NOT NULL,
  stamp INTEGER NOT NULL
) STRICT;
CREATE INDEX social_submission_account ON social_submission_log(owner_id,kind,stamp);
CREATE INDEX social_submission_expiry ON social_submission_log(stamp);
