ALTER TABLE rhythm_settings ADD COLUMN read_wellbeing INTEGER NOT NULL DEFAULT 0
  CHECK(read_wellbeing IN (0,1));
