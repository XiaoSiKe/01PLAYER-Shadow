CREATE TABLE lamp_schedules (
  seq INTEGER PRIMARY KEY,
  owner_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  confirmation_revision INTEGER NOT NULL CHECK(confirmation_revision > 0),
  revision INTEGER NOT NULL CHECK(revision >= confirmation_revision),
  status TEXT NOT NULL CHECK(status IN ('armed','queued','applied','rescheduled','cancelled','manual','missed')),
  due_at TEXT NOT NULL,
  wind_down_at TEXT NOT NULL,
  wake_date TEXT NOT NULL,
  timezone TEXT NOT NULL,
  confirmed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  queued_at TEXT,
  applied_at TEXT,
  command_id TEXT UNIQUE,
  reason TEXT,
  UNIQUE(device_id,confirmation_revision),
  CHECK((queued_at IS NULL) = (command_id IS NULL)),
  CHECK(applied_at IS NULL OR queued_at IS NOT NULL),
  FOREIGN KEY(owner_id,device_id) REFERENCES lamp_devices(owner_id,id) ON DELETE CASCADE,
  FOREIGN KEY(owner_id,device_id,command_id) REFERENCES lamp_commands(owner_id,device_id,id) ON DELETE CASCADE
) STRICT;
CREATE UNIQUE INDEX lamp_one_active_schedule ON lamp_schedules(device_id) WHERE status IN ('armed','queued');
CREATE INDEX lamp_schedule_deadline ON lamp_schedules(status,due_at);
CREATE INDEX lamp_schedule_history ON lamp_schedules(owner_id,device_id,seq DESC);

-- Stop further delivery in the very transaction that changes the player's choice.
CREATE TRIGGER lamp_schedule_stop_command AFTER UPDATE OF status ON lamp_schedules
WHEN OLD.status='queued' AND NEW.status IN ('rescheduled','cancelled','manual','missed') BEGIN
  UPDATE lamp_commands SET status=CASE WHEN NEW.reason='expired' THEN 'expired' ELSE 'revoked' END
    WHERE id=NEW.command_id AND status IN ('pending','delivered');
END;

-- A checked device may recover its journal after a stop. Retain both the stop
-- and the independently proven application time when the report arrives late.
CREATE TRIGGER lamp_schedule_receipt AFTER UPDATE OF status ON lamp_commands
WHEN NEW.status='acknowledged' AND OLD.status<>'acknowledged' BEGIN
  UPDATE lamp_schedules SET revision=revision+1, applied_at=NEW.acknowledged_at,
    updated_at=max(updated_at,NEW.acknowledged_at),
    status=CASE WHEN status='queued' THEN 'applied' ELSE status END WHERE command_id=NEW.id;
END;
CREATE TRIGGER lamp_schedule_command_ended AFTER UPDATE OF status ON lamp_commands
WHEN NEW.status IN ('revoked','superseded','expired') BEGIN
  UPDATE lamp_schedules SET revision=revision+1, reason=NEW.status,
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
    status=CASE WHEN NEW.status='expired' THEN 'missed' ELSE 'cancelled' END
    WHERE command_id=NEW.id AND status='queued';
END;
CREATE TRIGGER lamp_schedule_manual AFTER UPDATE OF manual_override ON lamp_devices
WHEN NEW.manual_override=1 AND OLD.manual_override=0 BEGIN
  UPDATE lamp_schedules SET revision=revision+1,status='manual',reason='manual',
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE device_id=NEW.id AND status IN ('armed','queued');
END;
CREATE TRIGGER lamp_schedule_revoke AFTER UPDATE OF control_granted ON lamp_devices
WHEN NEW.control_granted=0 AND OLD.control_granted=1 BEGIN
  UPDATE lamp_schedules SET revision=revision+1,status='cancelled',reason='revoked',
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE device_id=NEW.id AND status IN ('armed','queued');
END;
CREATE TRIGGER lamp_schedule_rhythm_disabled AFTER UPDATE OF enabled ON rhythm_settings
WHEN NEW.enabled=0 AND OLD.enabled=1 BEGIN
  UPDATE lamp_schedules SET revision=revision+1,status='cancelled',reason='rhythm-disabled',
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE owner_id=NEW.owner_id AND status IN ('armed','queued');
END;
CREATE TRIGGER lamp_schedule_rhythm_cleared AFTER DELETE ON rhythm_settings BEGIN
  UPDATE lamp_schedules SET revision=revision+1,status='cancelled',reason='rhythm-cleared',
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE owner_id=OLD.owner_id AND status IN ('armed','queued');
END;
