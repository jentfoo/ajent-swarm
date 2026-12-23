package app

import (
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/jentfoo/ajent-swarm/pkg/fleet"
	"github.com/jentfoo/ajent-swarm/pkg/store"
)

// newTestChainStore opens a throwaway database behind the production adapter.
func newTestChainStore(t *testing.T) chainStore {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), store.FileName))
	require.NoError(t, err)
	t.Cleanup(func() { _ = st.Close() })
	return chainStore{st: st}
}

func TestChainStore(t *testing.T) {
	t.Parallel()

	t.Run("every_field_round_trips", func(t *testing.T) {
		t.Parallel()
		cs := newTestChainStore(t)
		ctx := t.Context()

		// every column set, so a dropped mapping restores as a zeroed field
		want := fleet.Chain{
			ID: "chn_1", ParentID: "01P", ChildID: "01C",
			FinalPrompt: "wrap up", ChildPrompt: "continue", Command: "git status --short",
			StopParent: true, PendingID: "pd1", FinalAt: 90,
			State: fleet.ChainDelivering, Mark: "01B1",
			Composed:     "Prior session last message:\nhandoff answer\n\n----\n\ncontinue",
			FinalAttempt: 2, CreatedAt: 100, UpdatedAt: 200,
		}
		require.NoError(t, cs.SaveChain(ctx, want))
		rows, err := cs.LoadChains(ctx)
		require.NoError(t, err)
		require.Len(t, rows, 1)
		assert.Equal(t, want, rows[0])
	})

	t.Run("reset_attempt_round_trips", func(t *testing.T) {
		t.Parallel()
		cs := newTestChainStore(t)
		ctx := t.Context()

		// a reset final prompt counts its attempt and drops the line, so the
		// re-run never rebinds an earlier attempt's committed entry
		want := fleet.Chain{
			ID: "chn_1", ParentID: "01P", ChildID: "01C",
			FinalPrompt: "wrap up", ChildPrompt: "continue", Command: "git status --short",
			StopParent: true, PendingID: "pd1",
			State: fleet.ChainWaiting, FinalAttempt: 3, CreatedAt: 100, UpdatedAt: 300,
		}
		require.NoError(t, cs.SaveChain(ctx, want))
		rows, err := cs.LoadChains(ctx)
		require.NoError(t, err)
		require.Len(t, rows, 1)
		assert.Equal(t, want, rows[0])
	})
}
