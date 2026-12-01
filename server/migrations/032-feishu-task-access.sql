ALTER TABLE feishu_connections
ADD COLUMN task_access INTEGER NOT NULL DEFAULT 0 CHECK(task_access IN (0,1));
