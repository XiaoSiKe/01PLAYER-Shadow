ALTER TABLE tasks ADD COLUMN priority INTEGER NOT NULL DEFAULT 1 CHECK(priority IN (0,1,2));
DROP INDEX tasks_by_due_date;
CREATE INDEX tasks_by_due_date ON tasks(owner_id,due_date,priority,created_at,id);
