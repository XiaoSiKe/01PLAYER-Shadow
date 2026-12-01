CREATE TABLE social_site_settings (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  allow_square_requests INTEGER NOT NULL CHECK(allow_square_requests IN (0,1)),
  revision INTEGER NOT NULL CHECK(revision>0),
  search_key BLOB NOT NULL
) STRICT;
INSERT INTO social_site_settings VALUES(1,1,1,randomblob(32));
