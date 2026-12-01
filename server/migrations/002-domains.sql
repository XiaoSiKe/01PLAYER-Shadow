CREATE TABLE goals (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES players(id), title TEXT NOT NULL, reason TEXT NOT NULL,
  next_step TEXT NOT NULL, criteria TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('active','paused','done')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(owner_id,id)
) STRICT;
CREATE UNIQUE INDEX goals_one_active ON goals(owner_id) WHERE status='active';
CREATE TABLE courses (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES players(id), calendar_id TEXT NOT NULL, source_uid TEXT, occurrence_key TEXT NOT NULL,
  title TEXT NOT NULL, location TEXT NOT NULL, expected_travel_minutes REAL CHECK(expected_travel_minutes>=0), starts_at TEXT NOT NULL, ends_at TEXT NOT NULL CHECK(ends_at>starts_at),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(owner_id,id), UNIQUE(owner_id,calendar_id,source_uid,occurrence_key)
) STRICT;
CREATE INDEX courses_schedule ON courses(owner_id,starts_at);
CREATE TABLE books (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES players(id), title TEXT NOT NULL, kind TEXT NOT NULL,
  progress TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('reading','finished','paused')), created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, UNIQUE(owner_id,id)
) STRICT;
CREATE TABLE excerpts (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES players(id), book_id TEXT NOT NULL, goal_id TEXT,
  quote TEXT NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(owner_id,id),
  FOREIGN KEY(owner_id,book_id) REFERENCES books(owner_id,id), FOREIGN KEY(owner_id,goal_id) REFERENCES goals(owner_id,id)
) STRICT;
CREATE TABLE skills (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES players(id), goal_id TEXT, title TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(owner_id,id), FOREIGN KEY(owner_id,goal_id) REFERENCES goals(owner_id,id)
) STRICT;
CREATE TABLE practices (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES players(id), skill_id TEXT, excerpt_id TEXT, course_id TEXT,
  goal_id TEXT, title TEXT NOT NULL, evidence TEXT NOT NULL, cache_card TEXT, due_hint TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(owner_id,id),
  FOREIGN KEY(owner_id,skill_id) REFERENCES skills(owner_id,id), FOREIGN KEY(owner_id,excerpt_id) REFERENCES excerpts(owner_id,id),
  FOREIGN KEY(owner_id,course_id) REFERENCES courses(owner_id,id), FOREIGN KEY(owner_id,goal_id) REFERENCES goals(owner_id,id)
) STRICT;
CREATE INDEX practices_by_due ON practices(owner_id,due_hint);
CREATE TABLE tasks (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES players(id), goal_id TEXT, course_id TEXT, practice_id TEXT, project_id TEXT,
  title TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('open','done')), due_date TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(owner_id,id), FOREIGN KEY(owner_id,goal_id) REFERENCES goals(owner_id,id),
  FOREIGN KEY(owner_id,course_id) REFERENCES courses(owner_id,id), FOREIGN KEY(owner_id,practice_id) REFERENCES practices(owner_id,id)
) STRICT;
CREATE TABLE reflections (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES players(id), local_date TEXT NOT NULL, timezone TEXT NOT NULL,
  activity_id TEXT NOT NULL UNIQUE, plan_confirmed INTEGER NOT NULL DEFAULT 0, review_confirmed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(owner_id,local_date), FOREIGN KEY(owner_id,activity_id) REFERENCES activities(owner_id,id) ON DELETE CASCADE
) STRICT;
CREATE TABLE decisions (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES players(id), title TEXT NOT NULL, options TEXT NOT NULL, reason TEXT NOT NULL,
  choice TEXT NOT NULL, result TEXT NOT NULL, review_date TEXT, activity_id TEXT UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(owner_id,id),
  FOREIGN KEY(owner_id,activity_id) REFERENCES activities(owner_id,id) ON DELETE CASCADE
) STRICT;
CREATE TABLE vehicles (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES players(id), name TEXT NOT NULL, kind TEXT NOT NULL, parking TEXT NOT NULL,
  battery REAL CHECK(battery BETWEEN 0 AND 100), pickup_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(owner_id,id)
) STRICT;
CREATE TABLE trip_entries (
  activity_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, vehicle_id TEXT, course_id TEXT, mode TEXT NOT NULL, arrival TEXT NOT NULL,
  distance_km REAL CHECK(distance_km>=0), FOREIGN KEY(owner_id,activity_id) REFERENCES activities(owner_id,id) ON DELETE CASCADE,
  FOREIGN KEY(owner_id,vehicle_id) REFERENCES vehicles(owner_id,id), FOREIGN KEY(owner_id,course_id) REFERENCES courses(owner_id,id)
) STRICT;
CREATE TABLE reading_entries (
  activity_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, book_id TEXT NOT NULL, progress TEXT NOT NULL,
  FOREIGN KEY(owner_id,activity_id) REFERENCES activities(owner_id,id) ON DELETE CASCADE, FOREIGN KEY(owner_id,book_id) REFERENCES books(owner_id,id)
) STRICT;
CREATE TABLE practice_reviews (
  activity_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, practice_id TEXT NOT NULL, feedback TEXT NOT NULL, reviewed_at TEXT NOT NULL, FOREIGN KEY(owner_id,activity_id) REFERENCES activities(owner_id,id) ON DELETE CASCADE,
  FOREIGN KEY(owner_id,practice_id) REFERENCES practices(owner_id,id)
) STRICT;
CREATE TABLE journals (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, activity_id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(owner_id,activity_id) REFERENCES activities(owner_id,id) ON DELETE CASCADE
) STRICT;
CREATE TABLE relationships (
  id TEXT PRIMARY KEY, requester TEXT NOT NULL REFERENCES players(id), recipient TEXT NOT NULL REFERENCES players(id),
  kind TEXT NOT NULL CHECK(kind IN ('friend','partner')), status TEXT NOT NULL CHECK(status IN ('pending','accepted')),
  created_at TEXT NOT NULL, CHECK(requester<>recipient)
) STRICT;
CREATE UNIQUE INDEX relationships_pair ON relationships(min(requester,recipient),max(requester,recipient),kind);
CREATE INDEX relationships_to ON relationships(recipient,status);
CREATE INDEX relationships_from ON relationships(requester,status);
CREATE TABLE shared_items (
  id TEXT PRIMARY KEY, requester TEXT NOT NULL REFERENCES players(id), recipient TEXT NOT NULL REFERENCES players(id),
  friendship_id TEXT NOT NULL REFERENCES relationships(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('goal','availability','walk','anniversary')), title TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','accepted')), progress INTEGER NOT NULL DEFAULT 0 CHECK(progress>=0),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, CHECK(requester<>recipient)
) STRICT;
CREATE INDEX shared_items_to ON shared_items(recipient,status);
CREATE INDEX shared_items_from ON shared_items(requester,status);
CREATE TABLE achievements (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES players(id), title TEXT NOT NULL,
  trigger TEXT NOT NULL CHECK(trigger IN ('manual','reading','practice','trip')),
  threshold INTEGER NOT NULL CHECK(threshold>0), claimed_at TEXT, created_at TEXT NOT NULL, UNIQUE(owner_id,id)
) STRICT;
ALTER TABLE courses ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0 CHECK(cancelled IN (0,1));
CREATE TABLE goal_revisions (
  id INTEGER PRIMARY KEY, owner_id TEXT NOT NULL, goal_id TEXT NOT NULL, title TEXT NOT NULL, reason TEXT NOT NULL,
  next_step TEXT NOT NULL, criteria TEXT NOT NULL, status TEXT NOT NULL, recorded_at TEXT NOT NULL,
  FOREIGN KEY(owner_id,goal_id) REFERENCES goals(owner_id,id)
) STRICT;
CREATE INDEX goal_revisions_history ON goal_revisions(owner_id,goal_id,id);
CREATE INDEX tasks_goal ON tasks(owner_id,goal_id,status);
CREATE INDEX journals_owner ON journals(owner_id,created_at);
CREATE INDEX reading_entries_book ON reading_entries(owner_id,book_id);
CREATE INDEX trip_entries_vehicle ON trip_entries(owner_id,vehicle_id);
CREATE INDEX practice_reviews_practice ON practice_reviews(owner_id,practice_id);

-- Feedback is retained in the activity log; only the derived schedule is cached.
CREATE TRIGGER practice_invalidate_visibility AFTER UPDATE OF deleted_at,merged_into,notes ON activities
WHEN OLD.deleted_at IS NOT NEW.deleted_at OR OLD.merged_into IS NOT NEW.merged_into OR OLD.notes IS NOT NEW.notes
BEGIN
  UPDATE practices SET cache_card=NULL WHERE owner_id=NEW.owner_id AND id=(
    SELECT practice_id FROM practice_reviews WHERE activity_id=NEW.id
  );
END;
CREATE TRIGGER practice_invalidate_removal BEFORE DELETE ON practice_reviews
BEGIN
  UPDATE practices SET cache_card=NULL WHERE id=OLD.practice_id AND owner_id=OLD.owner_id;
END;
CREATE INDEX practice_reviews_date ON practice_reviews(owner_id,practice_id,reviewed_at DESC);

-- Only the aggregate count is exposed to the other participant.
CREATE TABLE shared_contributions (
  goal_id TEXT NOT NULL REFERENCES shared_items(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL, activity_id TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY(goal_id,owner_id,activity_id),
  FOREIGN KEY(owner_id,activity_id) REFERENCES activities(owner_id,id) ON DELETE CASCADE
) STRICT;
CREATE INDEX contributions_activity ON shared_contributions(owner_id,activity_id);
CREATE TRIGGER shared_items_require_friendship BEFORE INSERT ON shared_items
WHEN NOT EXISTS (
  SELECT 1 FROM relationships f WHERE f.id=NEW.friendship_id AND f.kind='friend' AND f.status='accepted'
  AND ((f.requester=NEW.requester AND f.recipient=NEW.recipient) OR (f.requester=NEW.recipient AND f.recipient=NEW.requester))
)
BEGIN
  SELECT RAISE(ABORT,'shared item requires accepted friendship between both parties');
END;
CREATE TRIGGER shared_contributions_require_consent BEFORE INSERT ON shared_contributions
WHEN NOT EXISTS (
  SELECT 1 FROM shared_items s WHERE s.id=NEW.goal_id AND s.kind='goal' AND s.status='accepted'
  AND NEW.owner_id IN (s.requester,s.recipient)
)
BEGIN
  SELECT RAISE(ABORT,'contribution requires accepted shared goal and participant');
END;

CREATE INDEX trips_by_course ON trip_entries(owner_id,course_id);
CREATE INDEX courses_by_location ON courses(owner_id,location);

CREATE VIEW accepted_goal_progress AS
SELECT s.id,s.requester,s.recipient,s.title,s.created_at,s.updated_at,
  s.progress+(
    SELECT count(DISTINCT root.id) FROM shared_contributions link
    JOIN activities a ON a.owner_id=link.owner_id AND a.id=link.activity_id
    JOIN activities root ON root.owner_id=a.owner_id AND root.id=COALESCE(a.merged_into,a.id)
    WHERE link.goal_id=s.id AND root.deleted_at IS NULL AND root.merged_into IS NULL
  ) AS progress
FROM shared_items s JOIN relationships f ON f.id=s.friendship_id
WHERE s.kind='goal' AND s.status='accepted' AND f.kind='friend' AND f.status='accepted';

CREATE TABLE shared_ai_consents (
  item_id TEXT NOT NULL REFERENCES shared_items(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES players(id),
  revision TEXT NOT NULL UNIQUE,
  granted_at TEXT NOT NULL,
  PRIMARY KEY(item_id,owner_id)
) STRICT;
CREATE INDEX shared_ai_consents_owner ON shared_ai_consents(owner_id,item_id);
CREATE TRIGGER shared_ai_consent_requires_participation BEFORE INSERT ON shared_ai_consents
WHEN NOT EXISTS (SELECT 1 FROM shared_items s WHERE s.id=NEW.item_id AND s.status='accepted'
  AND NEW.owner_id IN (s.requester,s.recipient))
BEGIN
  SELECT RAISE(ABORT,'AI consent requires accepted sharing and current participation');
END;
CREATE VIEW shared_ai_authorized AS
SELECT s.id,s.kind,s.requester,s.recipient,s.title,s.created_at,s.updated_at,
  outgoing.revision||':'||incoming.revision AS ai_grant_version
FROM shared_items s JOIN relationships f ON f.id=s.friendship_id
JOIN shared_ai_consents outgoing ON outgoing.item_id=s.id AND outgoing.owner_id=s.requester
JOIN shared_ai_consents incoming ON incoming.item_id=s.id AND incoming.owner_id=s.recipient
WHERE s.status='accepted' AND f.kind='friend' AND f.status='accepted';
