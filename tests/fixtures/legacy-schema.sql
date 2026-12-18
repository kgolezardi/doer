-- Frozen on-disk schema from Doer before workspace persistence. Test data only.
CREATE TABLE pursuits (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  name TEXT NOT NULL, sort_order INTEGER NOT NULL, archived_at TEXT
) STRICT;
CREATE TABLE plays (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  pursuit_id TEXT NOT NULL REFERENCES pursuits(id), text TEXT NOT NULL,
  bucket TEXT NOT NULL CHECK(bucket IN ('now','later','played')), sort_order INTEGER NOT NULL,
  now_sort_order INTEGER, recurrence TEXT CHECK(recurrence IS NULL OR recurrence = 'daily'), completed_on TEXT
) STRICT;
CREATE TABLE moves (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  pursuit_id TEXT NOT NULL REFERENCES pursuits(id), day TEXT NOT NULL, text TEXT NOT NULL, sort_order INTEGER NOT NULL
) STRICT;
CREATE TABLE daily_statuses (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  pursuit_id TEXT NOT NULL REFERENCES pursuits(id), day TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('thought','moved'))
) STRICT;
CREATE UNIQUE INDEX daily_status_active ON daily_statuses(user_id, pursuit_id, day) WHERE deleted_at IS NULL;
CREATE TABLE blocks (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  name TEXT NOT NULL, allocation_seconds INTEGER NOT NULL CHECK(allocation_seconds >= 60), sort_order INTEGER NOT NULL
) STRICT;
CREATE TABLE preferences (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  appearance TEXT NOT NULL CHECK(appearance IN ('dark','light')),
  color_theme TEXT NOT NULL CHECK(color_theme IN ('ember','saffron','moss','cornflower'))
) STRICT;
CREATE TABLE timer_state (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  day TEXT NOT NULL, active_block_id TEXT REFERENCES blocks(id),
  active_phase TEXT CHECK(active_phase IS NULL OR active_phase IN ('running','paused')),
  started_at_ms INTEGER, display_mode TEXT NOT NULL CHECK(display_mode IN ('remaining','elapsed')), revision INTEGER NOT NULL
) STRICT;
CREATE TABLE timer_totals (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  day TEXT NOT NULL, block_id TEXT NOT NULL REFERENCES blocks(id), elapsed_ms INTEGER NOT NULL CHECK(elapsed_ms >= 0),
  UNIQUE(user_id, day, block_id)
) STRICT;
