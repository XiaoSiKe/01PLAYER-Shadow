-- Client-generated run identifiers are unique within the authenticated account.
CREATE TABLE run_sessions (
  owner_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  activity_id TEXT NOT NULL,
  started_ms INTEGER NOT NULL,
  ended_ms INTEGER NOT NULL CHECK (ended_ms >= started_ms),
  active_ms INTEGER NOT NULL CHECK (active_ms BETWEEN 0 AND ended_ms-started_ms),
  distance_m INTEGER NOT NULL CHECK (distance_m >= 0),
  point_count INTEGER NOT NULL CHECK (point_count >= 0),
  chunk_count INTEGER NOT NULL CHECK (chunk_count >= 0),
  segments TEXT NOT NULL CHECK (json_valid(segments)),
  manifest_hash TEXT NOT NULL,
  PRIMARY KEY(owner_id,run_id),
  UNIQUE(owner_id,activity_id),
  FOREIGN KEY(owner_id,activity_id) REFERENCES activities(owner_id,id) ON DELETE CASCADE
) STRICT;
CREATE INDEX run_chronology ON run_sessions(owner_id,started_ms DESC,activity_id DESC);

-- GPS samples never participate in regular timeline / homepage reads.
CREATE TABLE run_track_chunks (
  owner_id TEXT NOT NULL, activity_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL CHECK(chunk_index >= 0),
  points TEXT NOT NULL CHECK(json_valid(points)), digest TEXT NOT NULL,
  PRIMARY KEY(owner_id,activity_id,chunk_index),
  FOREIGN KEY(owner_id,activity_id) REFERENCES run_sessions(owner_id,activity_id) ON DELETE CASCADE
) STRICT;

-- Only complete manifests become activities. Failed transfers can retry independently.
CREATE TABLE run_upload_chunks (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL, chunk_index INTEGER NOT NULL CHECK(chunk_index >= 0),
  points TEXT NOT NULL CHECK(json_valid(points)), digest TEXT NOT NULL,
  point_count INTEGER NOT NULL CHECK(point_count BETWEEN 1 AND 1000),
  uploaded_ms INTEGER NOT NULL,
  PRIMARY KEY(owner_id,run_id,chunk_index)
) STRICT;
CREATE INDEX run_upload_expiry ON run_upload_chunks(uploaded_ms);
