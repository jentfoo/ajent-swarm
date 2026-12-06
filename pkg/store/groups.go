package store

import (
	"context"
	"fmt"
	"time"
)

// Group is one row of the groups table with its members, oldest first.
type Group struct {
	ID        string
	Name      string
	Color     int // palette index, 1..8
	Members   []string
	CreatedAt int64 // unix milliseconds
	UpdatedAt int64 // unix milliseconds
}

// SaveGroup upserts one group row by id. Members are written separately.
func (s *Store) SaveGroup(ctx context.Context, g Group) error {
	const q = `INSERT INTO session_groups (id, name, color, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            color = excluded.color,
            updated_at = excluded.updated_at`
	if _, err := s.db.ExecContext(ctx, q, g.ID, g.Name, g.Color, g.CreatedAt, g.UpdatedAt); err != nil {
		return fmt.Errorf("save group %s: %w", g.ID, err)
	}
	return nil
}

// AssignSessions moves every named session into one group in a single
// transaction, replacing any previous membership. An empty group id removes
// them from every group.
func (s *Store) AssignSessions(ctx context.Context, groupID string, sessionIDs []string) error {
	if len(sessionIDs) == 0 {
		return nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("assign sessions: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	// one stamp per batch, so members read back in their assignment order
	addedAt := time.Now().UnixMilli()
	for _, id := range sessionIDs {
		if groupID == "" {
			if _, err = tx.ExecContext(ctx,
				`DELETE FROM session_group_members WHERE session_id = ?`, id); err != nil {
				return fmt.Errorf("unassign session %s: %w", id, err)
			}
			continue
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO session_group_members
            (session_id, group_id, added_at) VALUES (?, ?, ?)
            ON CONFLICT(session_id) DO UPDATE SET
                group_id = excluded.group_id,
                added_at = excluded.added_at`, id, groupID, addedAt); err != nil {
			return fmt.Errorf("assign session %s: %w", id, err)
		}
	}
	if err = tx.Commit(); err != nil {
		return fmt.Errorf("assign sessions: %w", err)
	}
	return nil
}

// DeleteGroup removes one group and every membership row pointing at it.
func (s *Store) DeleteGroup(ctx context.Context, id string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("delete group %s: %w", id, err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err = tx.ExecContext(ctx,
		`DELETE FROM session_group_members WHERE group_id = ?`, id); err != nil {
		return fmt.Errorf("delete group %s members: %w", id, err)
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM session_groups WHERE id = ?`, id); err != nil {
		return fmt.Errorf("delete group %s: %w", id, err)
	}
	if err = tx.Commit(); err != nil {
		return fmt.Errorf("delete group %s: %w", id, err)
	}
	return nil
}

// LoadGroups returns every group with its members, oldest first.
func (s *Store) LoadGroups(ctx context.Context) ([]Group, error) {
	const q = `SELECT id, name, color, created_at, updated_at
        FROM session_groups ORDER BY created_at, id`
	rows, err := s.db.QueryContext(ctx, q)
	if err != nil {
		return nil, fmt.Errorf("read groups: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var out []Group
	for rows.Next() {
		var g Group
		if err = rows.Scan(&g.ID, &g.Name, &g.Color, &g.CreatedAt, &g.UpdatedAt); err != nil {
			return nil, fmt.Errorf("scan group: %w", err)
		}
		out = append(out, g)
	}
	if err = rows.Err(); err != nil {
		return nil, fmt.Errorf("read groups: %w", err)
	}

	byID := make(map[string]*Group, len(out))
	for i := range out { // indexed after the reads, appends may have reallocated
		byID[out[i].ID] = &out[i]
	}

	const members = `SELECT session_id, group_id FROM session_group_members
        ORDER BY added_at, session_id`
	mrows, err := s.db.QueryContext(ctx, members)
	if err != nil {
		return nil, fmt.Errorf("read group members: %w", err)
	}
	defer func() { _ = mrows.Close() }()

	for mrows.Next() {
		var sessionID, groupID string
		if err = mrows.Scan(&sessionID, &groupID); err != nil {
			return nil, fmt.Errorf("scan group member: %w", err)
		}
		if g, ok := byID[groupID]; ok { // a row without its group is already gone
			g.Members = append(g.Members, sessionID)
		}
	}
	if err = mrows.Err(); err != nil {
		return nil, fmt.Errorf("read group members: %w", err)
	}
	return out, nil
}
