CREATE TABLE lamp_devices (
  owner_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  id TEXT NOT NULL UNIQUE,
  telemetry_since TEXT,
  control_granted INTEGER NOT NULL DEFAULT 0 CHECK(control_granted IN (0,1)),
  manual_override INTEGER NOT NULL DEFAULT 0 CHECK(manual_override IN (0,1)),
  last_lux REAL CHECK(last_lux BETWEEN 0 AND 200000),
  last_observed_at TEXT,
  bound_at TEXT NOT NULL,
  CHECK((last_lux IS NULL) = (last_observed_at IS NULL)),
  CHECK(telemetry_since IS NOT NULL OR last_lux IS NULL),
  UNIQUE(owner_id,id)
) STRICT;

CREATE TABLE lamp_commands (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  origin TEXT NOT NULL CHECK(origin IN ('shadow','manual')),
  scene TEXT NOT NULL CHECK(scene IN ('focus','relax','night','off','manual')),
  brightness INTEGER NOT NULL CHECK(brightness BETWEEN 0 AND 100),
  color_temperature_k INTEGER NOT NULL CHECK(color_temperature_k BETWEEN 2700 AND 6500),
  basis_kind TEXT NOT NULL CHECK(basis_kind IN ('preset','ambient','manual')),
  base_brightness INTEGER NOT NULL CHECK(base_brightness BETWEEN 0 AND 100),
  sample_lux REAL CHECK(sample_lux BETWEEN 0 AND 200000),
  sample_at TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending','delivered','acknowledged','superseded','revoked','expired')),
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  acknowledged_at TEXT,
  CHECK((origin='manual') = (scene='manual')),
  CHECK((sample_lux IS NULL) = (sample_at IS NULL)),
  CHECK((status='acknowledged') = (acknowledged_at IS NOT NULL)),
  FOREIGN KEY(owner_id,device_id) REFERENCES lamp_devices(owner_id,id) ON DELETE CASCADE,
  UNIQUE(owner_id,device_id,id)
) STRICT;
CREATE UNIQUE INDEX lamp_one_open_command ON lamp_commands(owner_id)
  WHERE status IN ('pending','delivered');
CREATE INDEX lamp_command_history ON lamp_commands(owner_id,issued_at DESC);
CREATE INDEX lamp_last_report ON lamp_commands(owner_id,acknowledged_at DESC)
  WHERE status='acknowledged';

CREATE TABLE lamp_events (
  seq INTEGER PRIMARY KEY,
  owner_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('bound','grants','telemetry','queued','delivered','acknowledged','resumed')),
  at TEXT NOT NULL,
  command_id TEXT,
  FOREIGN KEY(owner_id,device_id,command_id) REFERENCES lamp_commands(owner_id,device_id,id) ON DELETE CASCADE,
  FOREIGN KEY(owner_id,device_id) REFERENCES lamp_devices(owner_id,id) ON DELETE CASCADE
) STRICT;
CREATE INDEX lamp_event_history ON lamp_events(owner_id,seq DESC);
