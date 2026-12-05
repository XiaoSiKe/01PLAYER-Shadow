-- A spoken plan may specify a local start time without specifying a duration.
ALTER TABLE tasks ADD COLUMN planned_time TEXT
  CHECK (planned_time IS NULL OR (due_date IS NOT NULL AND
    planned_time GLOB '[0-2][0-9]:[0-5][0-9]' AND planned_time < '24:00'));
