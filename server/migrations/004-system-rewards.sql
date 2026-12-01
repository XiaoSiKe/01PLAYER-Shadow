-- The legacy achievements table contains player-authored text. Keep its data
-- available to personal exports while the new system uses catalog IDs only.
CREATE TABLE reward_schedule (
  owner_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  last_draw_ms INTEGER, last_draw_day TEXT, last_event_ms INTEGER
) STRICT;

CREATE TABLE reward_deliveries (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('achievement','event')), event_id TEXT,
  created_at TEXT NOT NULL, claim_key TEXT NOT NULL, claim_until_ms INTEGER NOT NULL,
  acknowledged_at TEXT, UNIQUE(owner_id,id),
  CHECK((kind='event')=(event_id IS NOT NULL))
) STRICT;
CREATE INDEX reward_encounter_history ON reward_deliveries(owner_id,event_id,created_at) WHERE kind='event';
CREATE INDEX reward_unseen_delivery ON reward_deliveries(owner_id,created_at,id)
  WHERE acknowledged_at IS NULL AND kind='achievement';

CREATE TABLE reward_unlocks (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE, achievement_id TEXT NOT NULL,
  unlocked_at TEXT NOT NULL, notify INTEGER NOT NULL CHECK(notify IN (0,1)), delivery_id TEXT,
  PRIMARY KEY(owner_id,achievement_id),
  FOREIGN KEY(owner_id,delivery_id) REFERENCES reward_deliveries(owner_id,id)
) STRICT;
CREATE INDEX reward_new_unlocks ON reward_unlocks(owner_id,delivery_id) WHERE notify=1;

-- Bounded idempotency window for pulses, including successful empty polls.
CREATE TABLE reward_pulses (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE, request_key TEXT NOT NULL,
  interactive INTEGER NOT NULL CHECK(interactive IN (0,1)), created_ms INTEGER NOT NULL, delivery_id TEXT,
  PRIMARY KEY(owner_id,request_key),
  FOREIGN KEY(owner_id,delivery_id) REFERENCES reward_deliveries(owner_id,id)
) STRICT;
CREATE INDEX reward_pulse_expiry ON reward_pulses(created_ms);

-- The projection contains only numeric metrics. All private free text remains
-- in its owning module. Reconciliation runs before the writer commits.
CREATE TABLE reward_progress (
  owner_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  metrics TEXT NOT NULL CHECK(json_valid(metrics))
) STRICT;
CREATE TABLE reward_dirty (
  owner_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  historical INTEGER NOT NULL DEFAULT 0 CHECK(historical IN (0,1))
) STRICT;
INSERT INTO reward_dirty(owner_id,historical) SELECT id,1 FROM players;

CREATE TRIGGER reward_friend_changed AFTER UPDATE OF status ON relationships
WHEN NEW.kind='friend' AND OLD.status<>NEW.status BEGIN
  INSERT OR IGNORE INTO reward_dirty(owner_id) VALUES(NEW.requester),(NEW.recipient);
END;
CREATE TRIGGER reward_friend_removed AFTER DELETE ON relationships
WHEN OLD.kind='friend' AND OLD.status='accepted' BEGIN
  INSERT OR IGNORE INTO reward_dirty(owner_id) VALUES(OLD.requester),(OLD.recipient);
END;
CREATE TRIGGER reward_shared_changed AFTER UPDATE OF status ON shared_items
WHEN NEW.kind='goal' AND OLD.status<>NEW.status BEGIN
  INSERT OR IGNORE INTO reward_dirty(owner_id) VALUES(NEW.requester),(NEW.recipient);
END;
CREATE TRIGGER reward_shared_removed AFTER DELETE ON shared_items
WHEN OLD.kind='goal' AND OLD.status='accepted' BEGIN
  INSERT OR IGNORE INTO reward_dirty(owner_id) VALUES(OLD.requester),(OLD.recipient);
END;
