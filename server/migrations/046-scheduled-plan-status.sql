ALTER TABLE courses ADD COLUMN plan_status TEXT NOT NULL DEFAULT 'open' CHECK(plan_status IN ('open','done'));
