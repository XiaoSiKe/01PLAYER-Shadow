ALTER TABLE shadow_conversations ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1));
CREATE INDEX shadow_conversations_pinned ON shadow_conversations(owner_id,pinned DESC,last_seq DESC);
CREATE TABLE shadow_deleted_conversations (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  id TEXT NOT NULL, last_seq INTEGER NOT NULL,
  PRIMARY KEY(owner_id,id)
) STRICT;
CREATE INDEX shadow_deleted_sequence ON shadow_deleted_conversations(owner_id,last_seq DESC);
CREATE TABLE shadow_saved_images (
  owner_id TEXT NOT NULL, seq INTEGER NOT NULL, image_cipher TEXT NOT NULL,
  PRIMARY KEY(owner_id,seq),
  FOREIGN KEY(owner_id,seq) REFERENCES shadow_turns(owner_id,seq) ON DELETE CASCADE
) STRICT;
