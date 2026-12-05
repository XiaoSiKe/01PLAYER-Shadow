CREATE TABLE report_editions (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  edition TEXT NOT NULL CHECK (edition IN ('morning','evening')),
  body TEXT NOT NULL,
  delivered_at TEXT NOT NULL,
  read_at TEXT,
  PRIMARY KEY(owner_id, day, edition)
) STRICT;
ALTER TABLE report_push_devices ADD COLUMN morning_sent_day TEXT;
ALTER TABLE report_push_devices ADD COLUMN morning_retry_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE report_push_devices ADD COLUMN evening_sent_day TEXT;
ALTER TABLE report_push_devices ADD COLUMN evening_retry_at INTEGER NOT NULL DEFAULT 0;
