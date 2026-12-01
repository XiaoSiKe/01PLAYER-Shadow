ALTER TABLE focus_sessions ADD COLUMN title TEXT NOT NULL DEFAULT '自由专注'
  CHECK(length(trim(title)) BETWEEN 1 AND 120);

UPDATE focus_sessions SET title = COALESCE((
  SELECT substr(g.title,1,120) FROM goals g
  WHERE g.owner_id=focus_sessions.owner_id AND g.id=focus_sessions.goal_id
), '自由专注') WHERE goal_id IS NOT NULL;

CREATE INDEX focus_by_title ON focus_sessions(owner_id,title);
