CREATE TABLE wecom_task_reminders (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  message_digest TEXT NOT NULL,
  predecessor TEXT NOT NULL,
  retry_after INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('unknown','sent','rejected'))
) STRICT;

-- A crash after the reservation may mean the group already received the reminder.
CREATE UNIQUE INDEX wecom_reserved_message ON wecom_task_reminders(message_digest,predecessor)
  WHERE state IN ('sent','unknown');
