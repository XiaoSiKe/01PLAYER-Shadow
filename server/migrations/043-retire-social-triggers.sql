DROP TRIGGER reward_friend_changed;
DROP TRIGGER reward_friend_removed;
DROP TRIGGER reward_shared_changed;
DROP TRIGGER reward_shared_removed;
DROP VIEW shared_ai_authorized;
DROP VIEW accepted_goal_progress;

UPDATE reward_unlocks SET notify=0 WHERE achievement_id IN ('handshake', 'double-flag') AND notify=1;
UPDATE reward_deliveries SET acknowledged_at=created_at
WHERE kind='achievement' AND acknowledged_at IS NULL
  AND EXISTS (SELECT 1 FROM reward_unlocks WHERE delivery_id=reward_deliveries.id)
  AND NOT EXISTS (
    SELECT 1 FROM reward_unlocks WHERE delivery_id=reward_deliveries.id
      AND achievement_id NOT IN ('handshake', 'double-flag')
  );
