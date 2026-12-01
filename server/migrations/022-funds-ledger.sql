-- A ledger can go below zero. Keep every existing balance snapshot and version.
ALTER TABLE supply_reports RENAME TO previous_supply_reports;
CREATE TABLE supply_reports (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK(version >= 1),
  available_cents INTEGER NOT NULL CHECK(abs(available_cents) <= 99999999999),
  daily_cents INTEGER NOT NULL CHECK(daily_cents BETWEEN 1 AND 99999999999),
  recorded_at TEXT NOT NULL,
  PRIMARY KEY(owner_id, version)
) STRICT;
INSERT INTO supply_reports SELECT * FROM previous_supply_reports;
DROP TABLE previous_supply_reports;

CREATE TABLE fund_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 1,
  kind TEXT NOT NULL CHECK(kind IN ('income','expense','opening','adjustment')),
  category TEXT NOT NULL,
  delta_cents INTEGER NOT NULL,
  local_date TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  CHECK(kind <> 'income' OR delta_cents > 0),
  CHECK(kind <> 'expense' OR delta_cents < 0)
) STRICT;
CREATE INDEX fund_entries_month ON fund_entries(owner_id,local_date DESC,id DESC);
