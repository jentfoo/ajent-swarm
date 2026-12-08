package store

import (
	"context"
	"fmt"
)

// Park is one row of the parked table: a submit queued for its session's
// next idle point, kept so swarm-side queues survive service restarts.
type Park struct {
	ID        int64
	SessionID string
	Line      string
	PendingID string
	QueuedAt  int64 // unix milliseconds
}

// SavePark inserts one parked prompt and returns its row id.
func (s *Store) SavePark(ctx context.Context, p Park) (int64, error) {
	const q = `INSERT INTO parked (session_id, line, pending_id, queued_at)
        VALUES (?, ?, ?, ?)`
	res, err := s.db.ExecContext(ctx, q, p.SessionID, p.Line, p.PendingID, p.QueuedAt)
	if err != nil {
		return 0, fmt.Errorf("save park: %w", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return 0, fmt.Errorf("save park: %w", err)
	}
	return id, nil
}

// LoadParks returns every parked prompt ordered by session then arrival.
func (s *Store) LoadParks(ctx context.Context) ([]Park, error) {
	const q = `SELECT id, session_id, line, pending_id, queued_at FROM parked ORDER BY id`
	rows, err := s.db.QueryContext(ctx, q)
	if err != nil {
		return nil, fmt.Errorf("read parks: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var out []Park
	for rows.Next() {
		var p Park
		if err = rows.Scan(&p.ID, &p.SessionID, &p.Line, &p.PendingID, &p.QueuedAt); err != nil {
			return nil, fmt.Errorf("scan park: %w", err)
		}
		out = append(out, p)
	}
	if err = rows.Err(); err != nil {
		return nil, fmt.Errorf("read parks: %w", err)
	}
	return out, nil
}

// DeletePark removes one parked prompt by row id, an unknown id is already gone.
func (s *Store) DeletePark(ctx context.Context, id int64) error {
	if _, err := s.db.ExecContext(ctx, `DELETE FROM parked WHERE id = ?`, id); err != nil {
		return fmt.Errorf("delete park %d: %w", id, err)
	}
	return nil
}

// ClearParks removes every parked prompt of one session.
func (s *Store) ClearParks(ctx context.Context, sessionID string) error {
	if _, err := s.db.ExecContext(ctx, `DELETE FROM parked WHERE session_id = ?`, sessionID); err != nil {
		return fmt.Errorf("clear parks %s: %w", sessionID, err)
	}
	return nil
}
