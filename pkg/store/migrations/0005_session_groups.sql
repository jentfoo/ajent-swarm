-- Session groups: a colored, optionally named bundle of sessions, at most one
-- group per session. Dissolved when no member is live anymore.
CREATE TABLE session_groups (
    id         TEXT PRIMARY KEY,
    name       TEXT    NOT NULL DEFAULT '',
    color      INTEGER NOT NULL,             -- palette index, 1..8
    created_at INTEGER NOT NULL,             -- unix milliseconds
    updated_at INTEGER NOT NULL              -- unix milliseconds
);

CREATE TABLE session_group_members (
    session_id TEXT    PRIMARY KEY,          -- one group per session
    group_id   TEXT    NOT NULL,
    added_at   INTEGER NOT NULL              -- unix milliseconds
);

CREATE INDEX IF NOT EXISTS idx_session_group_members_group
    ON session_group_members(group_id, added_at, session_id);
