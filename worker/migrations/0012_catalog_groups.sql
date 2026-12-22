CREATE TABLE catalog_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  request_key TEXT NOT NULL UNIQUE,
  version INTEGER NOT NULL DEFAULT 0
);

ALTER TABLE categories ADD COLUMN group_id INTEGER REFERENCES catalog_groups(id) ON DELETE SET NULL;
CREATE INDEX categories_catalog_group ON categories(group_id);
