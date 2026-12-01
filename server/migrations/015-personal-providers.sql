ALTER TABLE model_providers ADD COLUMN owner_id TEXT REFERENCES players(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX model_provider_owner ON model_providers(owner_id,id);
CREATE TABLE personal_model_default (
  owner_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  provider_id TEXT NOT NULL, model TEXT NOT NULL,
  FOREIGN KEY(owner_id,provider_id) REFERENCES model_providers(owner_id,id) ON DELETE CASCADE,
  FOREIGN KEY(provider_id,model) REFERENCES provider_models(provider_id,model) ON DELETE CASCADE
) STRICT;
