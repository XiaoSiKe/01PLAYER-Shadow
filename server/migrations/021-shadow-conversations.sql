CREATE TABLE shadow_conversations (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  first_seq INTEGER NOT NULL CHECK(first_seq > 0),
  last_seq INTEGER NOT NULL CHECK(last_seq >= first_seq),
  UNIQUE(owner_id,id)
) STRICT;
CREATE UNIQUE INDEX shadow_conversations_recent ON shadow_conversations(owner_id,last_seq DESC);

-- Old rows contain no reliable chat boundary. Each original exchange can be
-- reopened separately, while its seq and request key continue to resolve.
ALTER TABLE shadow_turns RENAME TO shadow_turns_legacy;
INSERT INTO shadow_conversations(id,owner_id,first_seq,last_seq)
  SELECT lower(hex(randomblob(16))),owner_id,seq,seq FROM shadow_turns_legacy;

CREATE TABLE shadow_turns (
  owner_id TEXT NOT NULL, seq INTEGER NOT NULL CHECK(seq>0),
  request_key TEXT NOT NULL, prompt TEXT NOT NULL, answer TEXT NOT NULL,
  attachments TEXT NOT NULL CHECK(json_valid(attachments)),
  mode TEXT NOT NULL CHECK(mode IN ('model','local')), created_at TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  PRIMARY KEY(owner_id,seq), UNIQUE(owner_id,request_key),
  FOREIGN KEY(owner_id,conversation_id) REFERENCES shadow_conversations(owner_id,id) ON DELETE CASCADE
) STRICT;
INSERT INTO shadow_turns(owner_id,seq,request_key,prompt,answer,attachments,mode,created_at,conversation_id)
  SELECT t.owner_id,t.seq,t.request_key,t.prompt,t.answer,t.attachments,t.mode,t.created_at,c.id
  FROM shadow_turns_legacy t JOIN shadow_conversations c ON c.owner_id=t.owner_id AND c.last_seq=t.seq;
DROP TABLE shadow_turns_legacy;
CREATE INDEX shadow_conversation_turns ON shadow_turns(owner_id,conversation_id,seq DESC);
CREATE INDEX shadow_conversation_tasks ON shadow_turns(owner_id,conversation_id,seq DESC)
  WHERE json_type(attachments,'$.task')='object';

-- Preserve explicit citations between exchanges from the old flat timeline.
-- The target chat id is looked up using both the original owner and turn number.
UPDATE shadow_turns AS origin
SET attachments=json_set(origin.attachments,'$.sources',json((
  SELECT json_group_array(json(CASE WHEN cited.seq IS NOT NULL
    THEN json_set(source.value,'$.conversationId',cited.conversation_id)
    ELSE origin.attachments -> ('$.sources[' || source.key || ']') END) ORDER BY source.key)
  FROM json_each(origin.attachments,'$.sources') source
  LEFT JOIN shadow_turns cited ON cited.owner_id=origin.owner_id AND cited.seq=(
    CASE WHEN source.type='object' AND source.value ->> '$.kind'='turn' THEN source.value ->> '$.id' END)
)))
WHERE json_type(origin.attachments,'$.sources')='array' AND EXISTS (
  SELECT 1 FROM json_each(origin.attachments,'$.sources') source
  WHERE source.type='object' AND source.value ->> '$.kind'='turn'
);
