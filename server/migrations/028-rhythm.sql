CREATE TABLE rhythm_settings (
  owner_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK(version > 0),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  wake_time TEXT NOT NULL,
  sleep_minutes INTEGER NOT NULL CHECK(sleep_minutes BETWEEN 1 AND 1440),
  region_key TEXT NOT NULL,
  read_sleep INTEGER NOT NULL CHECK(read_sleep IN (0,1)),
  read_training INTEGER NOT NULL CHECK(read_training IN (0,1)),
  read_tasks INTEGER NOT NULL CHECK(read_tasks IN (0,1)),
  read_voice INTEGER NOT NULL CHECK(read_voice IN (0,1))
) STRICT;

CREATE UNIQUE INDEX shadow_jobs_owner_id ON shadow_jobs(owner_id,id);
-- Keep a range in signed-in, sent source text. Derive the excerpt on display.
CREATE TABLE rhythm_observations (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES rhythm_settings(owner_id) ON DELETE CASCADE,
  turn_seq INTEGER,
  job_id TEXT,
  source_version INTEGER NOT NULL,
  source_at TEXT NOT NULL,
  quote_start INTEGER NOT NULL CHECK(quote_start >= 0),
  quote_length INTEGER NOT NULL CHECK(quote_length BETWEEN 1 AND 240),
  kind TEXT NOT NULL CHECK(kind IN ('stress','evening-task','late-training')),
  status TEXT NOT NULL CHECK(status IN ('candidate','confirmed')),
  version INTEGER NOT NULL CHECK(version > 0),
  expires_at TEXT NOT NULL,
  CHECK((turn_seq IS NULL) <> (job_id IS NULL)),
  FOREIGN KEY(owner_id,turn_seq) REFERENCES shadow_turns(owner_id,seq) ON DELETE CASCADE,
  FOREIGN KEY(owner_id,job_id) REFERENCES shadow_jobs(owner_id,id) ON DELETE CASCADE
) STRICT;
CREATE INDEX rhythm_observations_owner ON rhythm_observations(owner_id,source_at DESC);
CREATE INDEX rhythm_observations_expiry ON rhythm_observations(expires_at);
CREATE UNIQUE INDEX rhythm_observations_turn ON rhythm_observations(owner_id,turn_seq,kind,quote_start,quote_length) WHERE turn_seq IS NOT NULL;
CREATE UNIQUE INDEX rhythm_observations_job ON rhythm_observations(owner_id,job_id,kind,quote_start,quote_length) WHERE job_id IS NOT NULL;

CREATE TRIGGER rhythm_revoke_voice AFTER UPDATE OF read_voice ON rhythm_settings
WHEN NEW.read_voice=0 AND OLD.read_voice=1 BEGIN
  DELETE FROM rhythm_observations WHERE owner_id=NEW.owner_id;
END;
CREATE TRIGGER rhythm_changed_turn AFTER UPDATE OF prompt,attachments ON shadow_turns
WHEN NEW.prompt<>OLD.prompt
  OR json_extract(NEW.attachments,'$.voiceSource') IS NOT json_extract(OLD.attachments,'$.voiceSource')
  OR json_extract(NEW.attachments,'$.scheduleSource') IS NOT json_extract(OLD.attachments,'$.scheduleSource') BEGIN
  DELETE FROM rhythm_observations WHERE owner_id=NEW.owner_id AND turn_seq=NEW.seq;
END;
CREATE TRIGGER rhythm_changed_job AFTER UPDATE ON shadow_jobs
WHEN NEW.source_version<>OLD.source_version OR NEW.source_text<>OLD.source_text
  OR NEW.agenda_grant<>OLD.agenda_grant OR NEW.voice_source IS NOT OLD.voice_source
  OR NEW.state IN ('cancelled','revoked') BEGIN
  DELETE FROM rhythm_observations WHERE owner_id=NEW.owner_id AND job_id=NEW.id;
END;
