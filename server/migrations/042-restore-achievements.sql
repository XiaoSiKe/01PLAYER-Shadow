-- Reconcile existing records quietly; retain prior unlock IDs and dates.
INSERT INTO reward_dirty(owner_id,historical) SELECT id,1 FROM players WHERE true
ON CONFLICT(owner_id) DO UPDATE SET historical=1;

CREATE TRIGGER reward_friend_changed AFTER UPDATE OF status ON relationships
WHEN NEW.kind='friend' AND OLD.status<>NEW.status BEGIN
  INSERT OR IGNORE INTO reward_dirty(owner_id) VALUES(NEW.requester),(NEW.recipient);
END;
CREATE TRIGGER reward_friend_removed AFTER DELETE ON relationships
WHEN OLD.kind='friend' AND OLD.status='accepted' BEGIN
  INSERT OR IGNORE INTO reward_dirty(owner_id) VALUES(OLD.requester),(OLD.recipient);
END;
CREATE TRIGGER reward_shared_changed AFTER UPDATE OF status ON shared_items
WHEN NEW.kind='goal' AND OLD.status<>NEW.status BEGIN
  INSERT OR IGNORE INTO reward_dirty(owner_id) VALUES(NEW.requester),(NEW.recipient);
END;
CREATE TRIGGER reward_shared_removed AFTER DELETE ON shared_items
WHEN OLD.kind='goal' AND OLD.status='accepted' BEGIN
  INSERT OR IGNORE INTO reward_dirty(owner_id) VALUES(OLD.requester),(OLD.recipient);
END;
