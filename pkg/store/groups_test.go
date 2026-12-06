package store

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestGroups(t *testing.T) {
	t.Parallel()

	t.Run("save_and_load_round_trip", func(t *testing.T) {
		t.Parallel()
		st := newTestStore(t)
		ctx := t.Context()

		require.NoError(t, st.SaveGroup(ctx, Group{
			ID: "grp_1", Name: "login flow", Color: 3, CreatedAt: 100, UpdatedAt: 100,
		}))
		require.NoError(t, st.AssignSessions(ctx, "grp_1", []string{"01C", "01A", "01B"}))
		require.NoError(t, st.SaveGroup(ctx, Group{
			ID: "grp_2", Color: 5, CreatedAt: 200, UpdatedAt: 200,
		}))

		rows, err := st.LoadGroups(ctx)
		require.NoError(t, err)
		require.Len(t, rows, 2)

		assert.Equal(t, Group{ID: "grp_1", Name: "login flow", Color: 3,
			Members:   []string{"01A", "01B", "01C"}, // members order by added_at then id
			CreatedAt: 100, UpdatedAt: 100}, rows[0])
		assert.Equal(t, Group{ID: "grp_2", Color: 5, Members: nil,
			CreatedAt: 200, UpdatedAt: 200}, rows[1])

		// an upsert replaces everything except the created stamp
		require.NoError(t, st.SaveGroup(ctx, Group{
			ID: "grp_1", Name: "renamed", Color: 7, CreatedAt: 999, UpdatedAt: 300,
		}))
		rows, err = st.LoadGroups(ctx)
		require.NoError(t, err)
		require.Len(t, rows, 2)
		assert.Equal(t, int64(100), rows[0].CreatedAt)
		assert.Equal(t, "renamed", rows[0].Name)
		assert.Equal(t, 7, rows[0].Color)
	})

	t.Run("assign_moves_sessions_between_groups", func(t *testing.T) {
		t.Parallel()
		st := newTestStore(t)
		ctx := t.Context()

		for _, g := range []Group{{ID: "grp_1", Color: 1}, {ID: "grp_2", Color: 2}} {
			require.NoError(t, st.SaveGroup(ctx, g))
		}
		require.NoError(t, st.AssignSessions(ctx, "grp_1", []string{"01A"}))

		// a move overwrites the previous membership in one transaction
		require.NoError(t, st.AssignSessions(ctx, "grp_2", []string{"01A", "01B"}))
		rows, err := st.LoadGroups(ctx)
		require.NoError(t, err)
		memberOf := make(map[string]string)
		for _, g := range rows {
			for _, id := range g.Members {
				memberOf[id] = g.ID
			}
		}
		assert.Equal(t, map[string]string{"01A": "grp_2", "01B": "grp_2"}, memberOf)
	})

	t.Run("assign_empty_group_clears_membership", func(t *testing.T) {
		t.Parallel()
		st := newTestStore(t)
		ctx := t.Context()

		require.NoError(t, st.SaveGroup(ctx, Group{ID: "grp_1", Color: 1}))
		require.NoError(t, st.AssignSessions(ctx, "grp_1", []string{"01A", "01B"}))
		require.NoError(t, st.AssignSessions(ctx, "", []string{"01A"}))

		rows, err := st.LoadGroups(ctx)
		require.NoError(t, err)
		require.Len(t, rows, 1)
		assert.Equal(t, []string{"01B"}, rows[0].Members)

		require.NoError(t, st.AssignSessions(ctx, "", []string{"01B", "01GONE"}))
		rows, err = st.LoadGroups(ctx)
		require.NoError(t, err)
		assert.Empty(t, rows[0].Members)
	})

	t.Run("delete_removes_the_group_and_its_members", func(t *testing.T) {
		t.Parallel()
		st := newTestStore(t)
		ctx := t.Context()

		for _, id := range []string{"grp_1", "grp_2"} {
			require.NoError(t, st.SaveGroup(ctx, Group{ID: id, Color: 1}))
			require.NoError(t, st.AssignSessions(ctx, id, []string{id + "_member"}))
		}
		require.NoError(t, st.DeleteGroup(ctx, "grp_1"))
		require.NoError(t, st.DeleteGroup(ctx, "grp_gone")) // unknown ids stay clean

		rows, err := st.LoadGroups(ctx)
		require.NoError(t, err)
		require.Len(t, rows, 1)
		assert.Equal(t, "grp_2", rows[0].ID)
		assert.Equal(t, []string{"grp_2_member"}, rows[0].Members)

		// the deleted group's membership rows went with it
		var count int
		require.NoError(t, st.db.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM session_group_members WHERE group_id = 'grp_1'`).Scan(&count))
		assert.Zero(t, count)
	})

	t.Run("migration_applies_once", func(t *testing.T) {
		t.Parallel()
		st := newTestStore(t)

		tables, err := tableNames(t, st)
		require.NoError(t, err)
		assert.Contains(t, tables, "session_groups")
		assert.Contains(t, tables, "session_group_members")

		ctx := t.Context()
		var versions []int
		rows, err := st.db.QueryContext(ctx,
			`SELECT version FROM schema_migrations WHERE version = 5`)
		require.NoError(t, err)
		for rows.Next() {
			var v int
			require.NoError(t, rows.Scan(&v))
			versions = append(versions, v)
		}
		require.NoError(t, rows.Close())
		assert.Equal(t, []int{5}, versions) // the bookkeeping keeps it idempotent
	})
}
