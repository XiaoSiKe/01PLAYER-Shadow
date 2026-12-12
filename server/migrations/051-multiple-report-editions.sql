CREATE TABLE report_editions_multiple (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  edition TEXT NOT NULL,
  body TEXT NOT NULL,
  delivered_at TEXT NOT NULL,
  read_at TEXT,
  PRIMARY KEY(owner_id, day, edition)
) STRICT;
INSERT INTO report_editions_multiple SELECT * FROM report_editions;
DROP TABLE report_editions;
ALTER TABLE report_editions_multiple RENAME TO report_editions;

CREATE TABLE report_edition_deliveries (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES report_push_devices(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  edition TEXT NOT NULL,
  delivered_at TEXT,
  retry_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(owner_id, device_id, day, edition)
) STRICT;
CREATE INDEX report_edition_deliveries_owner ON report_edition_deliveries(owner_id,day,edition);
INSERT INTO report_edition_deliveries(owner_id,device_id,day,edition,delivered_at,retry_at)
  SELECT owner_id,id,morning_sent_day,'morning',morning_sent_day,morning_retry_at FROM report_push_devices WHERE morning_sent_day IS NOT NULL;
INSERT INTO report_edition_deliveries(owner_id,device_id,day,edition,delivered_at,retry_at)
  SELECT owner_id,id,evening_sent_day,'evening',evening_sent_day,evening_retry_at FROM report_push_devices WHERE evening_sent_day IS NOT NULL;
