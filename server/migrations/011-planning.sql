ALTER TABLE courses ADD COLUMN important INTEGER NOT NULL DEFAULT 0 CHECK(important IN (0,1));

CREATE TABLE focus_sessions (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  goal_id TEXT,
  started_ms INTEGER NOT NULL,
  planned_end_ms INTEGER NOT NULL CHECK(planned_end_ms > started_ms),
  ended_ms INTEGER CHECK(ended_ms BETWEEN started_ms AND planned_end_ms),
  FOREIGN KEY(owner_id,goal_id) REFERENCES goals(owner_id,id)
) STRICT;
CREATE INDEX focus_by_owner ON focus_sessions(owner_id,started_ms DESC);

ALTER TABLE run_sessions ADD COLUMN target_m INTEGER CHECK(target_m IN (3000,5000,10000));
