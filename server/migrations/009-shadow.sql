CREATE TABLE model_providers (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, protocol TEXT NOT NULL CHECK(protocol IN ('chat','responses')),
  base_url TEXT NOT NULL, path TEXT NOT NULL, secret TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE TABLE provider_models (
  provider_id TEXT NOT NULL REFERENCES model_providers(id) ON DELETE CASCADE,
  model TEXT NOT NULL, PRIMARY KEY(provider_id,model)
) STRICT;
CREATE TABLE model_default (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1), provider_id TEXT NOT NULL, model TEXT NOT NULL,
  FOREIGN KEY(provider_id,model) REFERENCES provider_models(provider_id,model) ON DELETE CASCADE
) STRICT;
INSERT INTO model_providers(id,name,protocol,base_url,path,secret)
SELECT 'legacy','原有模型服务','chat',base_url,'/chat/completions',secret FROM model_settings;
INSERT INTO provider_models SELECT 'legacy',model FROM model_settings;
INSERT INTO model_default SELECT 1,'legacy',model FROM model_settings;
DROP TABLE model_settings;

CREATE TABLE shadow_turns (
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK(seq>0), request_key TEXT NOT NULL,
  prompt TEXT NOT NULL, answer TEXT NOT NULL, attachments TEXT NOT NULL CHECK(json_valid(attachments)),
  mode TEXT NOT NULL CHECK(mode IN ('model','local')), created_at TEXT NOT NULL,
  PRIMARY KEY(owner_id,seq), UNIQUE(owner_id,request_key)
) STRICT;
