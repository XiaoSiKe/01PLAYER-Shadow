CREATE TABLE course_subscriptions (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  host TEXT NOT NULL,
  secret TEXT NOT NULL,
  revision TEXT NOT NULL,
  synced_at INTEGER NOT NULL,
  next_sync INTEGER NOT NULL,
  failed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(owner_id,id)
) STRICT;
CREATE INDEX course_subscriptions_due ON course_subscriptions(next_sync);
