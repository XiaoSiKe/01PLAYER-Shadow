ALTER TABLE tasks ADD COLUMN deleted_at TEXT;
CREATE VIEW active_tasks AS SELECT * FROM tasks WHERE deleted_at IS NULL;
CREATE INDEX tasks_in_trash ON tasks(owner_id,deleted_at DESC,id) WHERE deleted_at IS NOT NULL;
