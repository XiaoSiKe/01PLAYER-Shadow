CREATE INDEX tasks_by_due_date ON tasks(owner_id,due_date,created_at,id);
CREATE INDEX tasks_completed_page ON tasks(owner_id,coalesce(due_date,'') DESC,created_at DESC,id);
