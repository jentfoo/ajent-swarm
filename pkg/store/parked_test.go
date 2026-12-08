package store

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestParks(t *testing.T) {
	t.Parallel()

	t.Run("load_returns_every_row_in_arrival_order", func(t *testing.T) {
		t.Parallel()
		st := newTestStore(t)
		ctx := t.Context()

		for _, p := range []Park{
			{SessionID: "01A", Line: "first", PendingID: "p1", QueuedAt: 100},
			{SessionID: "01A", Line: "second", QueuedAt: 200},
			{SessionID: "01B", Line: "other session", PendingID: "p3", QueuedAt: 150},
		} {
			id, err := st.SavePark(ctx, p)
			require.NoError(t, err)
			assert.Positive(t, id)
		}

		rows, err := st.LoadParks(ctx)
		require.NoError(t, err)
		require.Len(t, rows, 3)
		for i, want := range []string{"first", "second", "other session"} {
			assert.Equal(t, want, rows[i].Line) // row id order, arrival per session
		}
	})

	t.Run("delete_removes_only_the_named_row", func(t *testing.T) {
		t.Parallel()
		st := newTestStore(t)
		ctx := t.Context()

		id, err := st.SavePark(ctx, Park{SessionID: "01A", Line: "kept", QueuedAt: 100})
		require.NoError(t, err)
		gone, err := st.SavePark(ctx, Park{SessionID: "01A", Line: "gone", QueuedAt: 200})
		require.NoError(t, err)

		require.NoError(t, st.DeletePark(ctx, gone))
		require.NoError(t, st.DeletePark(ctx, gone+1)) // unknown ids stay clean

		rows, err := st.LoadParks(ctx)
		require.NoError(t, err)
		require.Len(t, rows, 1)
		assert.Equal(t, id, rows[0].ID)
	})

	t.Run("clear_removes_one_session_only", func(t *testing.T) {
		t.Parallel()
		st := newTestStore(t)
		ctx := t.Context()

		for _, p := range []Park{
			{SessionID: "01A", Line: "a1", QueuedAt: 100},
			{SessionID: "01B", Line: "b1", QueuedAt: 200},
		} {
			_, err := st.SavePark(ctx, p)
			require.NoError(t, err)
		}

		require.NoError(t, st.ClearParks(ctx, "01A"))
		rows, err := st.LoadParks(ctx)
		require.NoError(t, err)
		require.Len(t, rows, 1)
		assert.Equal(t, "01B", rows[0].SessionID)
	})
}
