CREATE TABLE coach_delegations (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  conversation_id TEXT,
  endpoint TEXT NOT NULL,
  source_text TEXT NOT NULL,
  message_id TEXT NOT NULL UNIQUE,
  context_id TEXT NOT NULL UNIQUE,
  remote_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('confirmed','working','ready','needs_input','failed','stopped','saved')),
  cancel_pending INTEGER NOT NULL DEFAULT 0 CHECK (cancel_pending IN (0,1)),
  note TEXT NOT NULL DEFAULT '',
  draft TEXT CHECK (draft IS NULL OR json_valid(draft)),
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  UNIQUE(owner_id,task_id),
  UNIQUE(endpoint,remote_id)
) STRICT;
CREATE INDEX coach_owner ON coach_delegations(owner_id,created_at DESC,id);
