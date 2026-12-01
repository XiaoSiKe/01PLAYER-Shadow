CREATE INDEX tasks_search_titles ON tasks(owner_id,goal_id,title) WHERE deleted_at IS NULL;
