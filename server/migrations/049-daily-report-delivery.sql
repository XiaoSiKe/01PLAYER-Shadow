CREATE TABLE daily_report_messages (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  delivered_at TEXT NOT NULL,
  read_at TEXT,
  PRIMARY KEY(owner_id, day)
) STRICT;
CREATE TABLE report_push_identity (
  id INTEGER PRIMARY KEY CHECK(id=1),
  public_key TEXT NOT NULL,
  sealed_private_key TEXT NOT NULL
) STRICT;
CREATE TABLE report_push_devices (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  account_revision INTEGER NOT NULL,
  subscription TEXT NOT NULL,
  sent_day TEXT,
  retry_at INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX report_push_devices_owner ON report_push_devices(owner_id);
