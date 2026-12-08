-- Parked prompts survive service restarts: one row per submit queued for its
-- session's next idle point, removed when the line lands, pops for edit or
-- the session exits.
CREATE TABLE parked (
    id         INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL,
    line       TEXT NOT NULL,
    pending_id TEXT NOT NULL DEFAULT '',
    queued_at  INTEGER NOT NULL -- unix milliseconds
);

CREATE INDEX idx_parked_session ON parked (session_id, id);
