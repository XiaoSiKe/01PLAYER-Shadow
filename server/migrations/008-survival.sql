CREATE TABLE supply_reports (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK(version >= 1),
  available_cents INTEGER NOT NULL CHECK(available_cents BETWEEN 0 AND 99999999999),
  daily_cents INTEGER NOT NULL CHECK(daily_cents BETWEEN 1 AND 99999999999),
  recorded_at TEXT NOT NULL,
  PRIMARY KEY(owner_id, version)
) STRICT;

ALTER TABLE reward_deliveries ADD COLUMN stage_reason TEXT CHECK(stage_reason IN ('health','funds','both'));
CREATE UNIQUE INDEX reward_survival_stage ON reward_deliveries(owner_id, event_id)
  WHERE kind='event' AND event_id IN ('survival-1','survival-2','survival-3');
