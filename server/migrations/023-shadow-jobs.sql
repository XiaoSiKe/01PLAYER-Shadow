CREATE TABLE shadow_jobs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK(state IN ('queued','running','ready','declined','saved','failed','revoked','cancelled')),
  version INTEGER NOT NULL DEFAULT 1,
  source_text TEXT NOT NULL,
  source_version INTEGER NOT NULL DEFAULT 1,
  source_at TEXT NOT NULL,
  zone TEXT NOT NULL,
  agenda_grant INTEGER NOT NULL CHECK(agenda_grant IN (0,1)),
  account_revision INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('model','local')),
  provider_revision TEXT,
  checkpoint TEXT CHECK(checkpoint IS NULL OR json_valid(checkpoint)),
  proposal TEXT CHECK(proposal IS NULL OR json_valid(proposal)),
  task_id TEXT,
  stage TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(owner_id, task_id) REFERENCES tasks(owner_id,id),
  UNIQUE(owner_id,task_id)
) STRICT;
CREATE INDEX shadow_jobs_queue ON shadow_jobs(state,updated_at);
CREATE INDEX shadow_jobs_owner ON shadow_jobs(owner_id,created_at DESC,id DESC);
