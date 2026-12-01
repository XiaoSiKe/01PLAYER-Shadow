ALTER TABLE decisions ADD COLUMN next_step TEXT NOT NULL DEFAULT '';

-- Store pointers only. The referenced record or sharing grant can change later.
CREATE TABLE decision_evidence (
  owner_id TEXT NOT NULL,
  decision_id TEXT NOT NULL,
  reference TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  PRIMARY KEY (owner_id, decision_id, reference),
  UNIQUE (owner_id, decision_id, position),
  FOREIGN KEY (owner_id, decision_id) REFERENCES decisions(owner_id, id) ON DELETE CASCADE
) STRICT;
