CREATE TABLE lamp_links (
  owner_id TEXT NOT NULL,
  device_id TEXT PRIMARY KEY,
  pair_code_hash TEXT UNIQUE,
  pair_expires_at TEXT,
  token_hash TEXT UNIQUE,
  generation INTEGER NOT NULL DEFAULT 0,
  session_hash TEXT,
  session_epoch INTEGER NOT NULL DEFAULT 0,
  connected_at TEXT,
  last_seen_at TEXT,
  manual_operation_id TEXT,
  CHECK((pair_code_hash IS NULL) = (pair_expires_at IS NULL)),
  CHECK((session_hash IS NULL) = (connected_at IS NULL)),
  CHECK(session_hash IS NULL OR last_seen_at IS NOT NULL),
  FOREIGN KEY(owner_id,device_id) REFERENCES lamp_devices(owner_id,id) ON DELETE CASCADE
) STRICT;

-- The device's proof of delivery is separate from the player's lighting history.
CREATE TABLE lamp_link_deliveries (
  owner_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  command_id TEXT PRIMARY KEY,
  generation INTEGER NOT NULL,
  session_epoch INTEGER NOT NULL,
  checked_at TEXT,
  interrupted_at TEXT,
  FOREIGN KEY(owner_id,device_id,command_id) REFERENCES lamp_commands(owner_id,device_id,id) ON DELETE CASCADE
) STRICT;

CREATE TABLE lamp_knob_operations (
  owner_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  command_id TEXT NOT NULL UNIQUE,
  PRIMARY KEY(device_id,operation_id),
  FOREIGN KEY(owner_id,device_id,command_id) REFERENCES lamp_commands(owner_id,device_id,id) ON DELETE CASCADE
) STRICT;

-- Also capture stops initiated by another module, such as disabling the rhythm plan.
CREATE TRIGGER lamp_link_delivery_stopped AFTER UPDATE OF status ON lamp_commands
WHEN OLD.status='delivered' AND NEW.status IN ('revoked','superseded','expired') BEGIN
  UPDATE lamp_link_deliveries SET interrupted_at=CASE WHEN NEW.status='expired' THEN NEW.expires_at
    ELSE strftime('%Y-%m-%dT%H:%M:%fZ','now') END
    WHERE command_id=NEW.id AND checked_at IS NOT NULL AND interrupted_at IS NULL;
END;

CREATE INDEX lamp_event_ack_time ON lamp_events(command_id,at) WHERE kind='acknowledged';
