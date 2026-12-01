CREATE TABLE players (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  timezone TEXT NOT NULL
) STRICT;

-- One row per recorded activity. The visible root contains the consolidated time
-- and duration so every domain, including SQL reports, sees the same facts.
CREATE TABLE activities (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  local_date TEXT NOT NULL,
  period TEXT,
  timezone TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  duration_minutes REAL CHECK(duration_minutes>=0),
  notes TEXT NOT NULL DEFAULT '',
  outing_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
  deleted_at TEXT,
  user_deleted INTEGER NOT NULL DEFAULT 0 CHECK(user_deleted IN (0,1)),
  merged_into TEXT,
  sort_time TEXT NOT NULL,
  UNIQUE(owner_id,id),
  CHECK(merged_into IS NULL OR merged_into<>id),
  FOREIGN KEY(owner_id,merged_into) REFERENCES activities(owner_id,id)
) STRICT;
CREATE INDEX activity_timeline ON activities(owner_id, local_date DESC,sort_time DESC,id DESC)
  WHERE deleted_at IS NULL AND merged_into IS NULL;
CREATE INDEX activity_kind_date ON activities(owner_id,kind,local_date) WHERE deleted_at IS NULL;
CREATE INDEX activity_merge_group ON activities(owner_id,merged_into);

-- Retain each contribution independently so a source update, user correction
-- or unmerge can rebuild the canonical row without discarding its evidence.
CREATE TABLE activity_inputs (
  owner_id TEXT NOT NULL, activity_id TEXT PRIMARY KEY,
  title TEXT NOT NULL, local_date TEXT NOT NULL, timezone TEXT NOT NULL, period TEXT,
  started_at TEXT, ended_at TEXT, duration_minutes REAL CHECK(duration_minutes>=0),
  notes TEXT NOT NULL, outing_id TEXT, details TEXT NOT NULL CHECK(json_valid(details)),
  tags TEXT NOT NULL CHECK(json_valid(tags)), corrections TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(corrections)),
  withdrawn_at TEXT,
  FOREIGN KEY(owner_id,activity_id) REFERENCES activities(owner_id,id) ON DELETE CASCADE
) STRICT;
CREATE TABLE activity_sources (
  owner_id TEXT NOT NULL, activity_id TEXT NOT NULL, provider TEXT NOT NULL, account TEXT NOT NULL,
  external_id TEXT NOT NULL, content_hash TEXT NOT NULL,
  PRIMARY KEY(owner_id,provider,account,external_id), UNIQUE(owner_id,activity_id),
  FOREIGN KEY(owner_id,activity_id) REFERENCES activities(owner_id,id) ON DELETE CASCADE
) STRICT;
CREATE TABLE workout_exercises (
  owner_id TEXT NOT NULL, activity_id TEXT NOT NULL, exercise_index INTEGER NOT NULL,
  title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', superset_id TEXT, template_id TEXT,
  PRIMARY KEY(owner_id,activity_id,exercise_index),
  FOREIGN KEY(owner_id,activity_id) REFERENCES activities(owner_id,id) ON DELETE CASCADE
) STRICT;
CREATE TABLE workout_sets (
  owner_id TEXT NOT NULL, activity_id TEXT NOT NULL, exercise_index INTEGER NOT NULL, set_index INTEGER NOT NULL,
  type TEXT NOT NULL, reps INTEGER CHECK(reps>=0), weight_kg REAL CHECK(weight_kg>=0),
  distance_meters REAL CHECK(distance_meters>=0), duration_seconds REAL CHECK(duration_seconds>=0), rpe REAL CHECK(rpe BETWEEN 0 AND 10),
  PRIMARY KEY(owner_id,activity_id,exercise_index,set_index),
  FOREIGN KEY(owner_id,activity_id,exercise_index) REFERENCES workout_exercises(owner_id,activity_id,exercise_index) ON DELETE CASCADE
) STRICT;
CREATE TABLE activity_separations (
  owner_id TEXT NOT NULL, first_id TEXT NOT NULL, second_id TEXT NOT NULL,
  PRIMARY KEY(owner_id,first_id,second_id), CHECK(first_id<second_id),
  FOREIGN KEY(owner_id,first_id) REFERENCES activities(owner_id,id) ON DELETE CASCADE,
  FOREIGN KEY(owner_id,second_id) REFERENCES activities(owner_id,id) ON DELETE CASCADE
) STRICT;
CREATE TABLE training_imports (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  provider TEXT NOT NULL, occurred_at TEXT NOT NULL, created_count INTEGER NOT NULL,
  updated_count INTEGER NOT NULL, skipped_count INTEGER NOT NULL, merged_count INTEGER NOT NULL
) STRICT;
CREATE INDEX training_import_history ON training_imports(owner_id,occurred_at DESC);
CREATE TABLE command_receipts (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE, request_key TEXT NOT NULL,
  digest TEXT NOT NULL, response TEXT NOT NULL, PRIMARY KEY(owner_id,request_key)
) STRICT;
CREATE TABLE activity_tombstones (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL, PRIMARY KEY(owner_id,fingerprint)
) STRICT;
CREATE INDEX activity_inputs_owner ON activity_inputs(owner_id,activity_id);
-- Typed effective self-reports; original values remain in the source snapshot.
CREATE TABLE health_observations (
  owner_id TEXT NOT NULL, activity_id TEXT NOT NULL, metric TEXT NOT NULL CHECK(metric IN ('life','energy','satiety','recovery')),
  value REAL NOT NULL CHECK(value BETWEEN 0 AND 100), PRIMARY KEY(owner_id,metric,activity_id),
  FOREIGN KEY(owner_id,activity_id) REFERENCES activities(owner_id,id) ON DELETE CASCADE
) STRICT;
