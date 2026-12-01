ALTER TABLE shadow_jobs ADD COLUMN voice_source TEXT
  CHECK(voice_source IS NULL OR json_valid(voice_source));

-- Support diagnosis without retaining source text, quoted evidence, or model output.
CREATE TABLE shadow_job_events (
  seq INTEGER PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES shadow_jobs(id) ON DELETE CASCADE,
  state TEXT NOT NULL,
  stage TEXT NOT NULL,
  version INTEGER NOT NULL,
  source_version INTEGER NOT NULL,
  at TEXT NOT NULL
) STRICT;
CREATE INDEX shadow_job_events_job ON shadow_job_events(job_id,seq);
CREATE TRIGGER shadow_job_accepted AFTER INSERT ON shadow_jobs BEGIN
  INSERT INTO shadow_job_events(job_id,state,stage,version,source_version,at)
    VALUES(NEW.id,NEW.state,NEW.stage,NEW.version,NEW.source_version,NEW.created_at);
END;
CREATE TRIGGER shadow_job_transition AFTER UPDATE ON shadow_jobs
  WHEN NEW.state<>OLD.state OR NEW.stage<>OLD.stage OR NEW.version<>OLD.version BEGIN
  INSERT INTO shadow_job_events(job_id,state,stage,version,source_version,at)
    VALUES(NEW.id,NEW.state,NEW.stage,NEW.version,NEW.source_version,NEW.updated_at);
END;

CREATE INDEX shadow_turn_task_origin
  ON shadow_turns(owner_id,json_extract(attachments,'$.task.id'),seq)
  WHERE json_type(attachments,'$.task')='object';
