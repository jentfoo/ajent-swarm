package fleet

import (
	"context"
	"errors"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	fleettest "github.com/jentfoo/ajent-swarm/pkg/fleet/fleettest"
	"github.com/jentfoo/ajent-swarm/pkg/testutil"
)

// flakyTitleStore fails reads while armed, simulating the failed start seed
// that leaves a manager cache cold over rows its store still holds.
type flakyTitleStore struct {
	*memStore
	fail atomic.Bool
}

func (s *flakyTitleStore) SessionTitles(ctx context.Context) (map[string]string, error) {
	if s.fail.Load() {
		return nil, errors.New("read forced to fail")
	}
	return s.memStore.SessionTitles(ctx)
}

func (s *flakyTitleStore) SessionTitle(ctx context.Context, sessionID string) (string, bool, error) {
	if s.fail.Load() {
		return "", false, errors.New("read forced to fail")
	}
	return s.memStore.SessionTitle(ctx, sessionID)
}

func TestTitles(t *testing.T) {
	t.Run("manager_titles", func(t *testing.T) {
		m, home := newTestFleetWithTitles(t, newMemStore())

		f := fleettest.New(t, home, fleettest.Options{SessionID: "01TITLED0000000000"})
		f.WriteRegistry(t, os.Getpid(), time.Now())
		waitForState(t, m, f.SessionID(), ChildOnline)

		// a rename writes through and shows up on the listing
		require.NoError(t, m.SetTitle(t.Context(), f.SessionID(), "fix login flow"))
		rows := m.Sessions()
		require.Len(t, rows, 1)
		assert.Equal(t, "fix login flow", rows[0].Title)
		assert.Empty(t, rows[0].Name)

		// clearing falls back to name-less labels
		require.NoError(t, m.SetTitle(t.Context(), f.SessionID(), ""))
		rows = m.Sessions()
		require.Len(t, rows, 1)
		assert.Empty(t, rows[0].Title)
	})

	t.Run("titles_survive_restart", func(t *testing.T) {
		store := newMemStore()
		m := New(Options{Log: testLogger(), Store: store, Discover: noLive, SavedSessions: noSaved})
		ctx, cancel := context.WithCancel(t.Context())
		m.Start(ctx)
		require.NoError(t, m.SetTitle(ctx, "01TITLED0000000000", "couch session"))
		m.Stop()
		cancel()

		// a fresh manager over the same store loads its titles at Start
		m2 := New(Options{Log: testLogger(), Store: store, Discover: noLive, SavedSessions: noSaved})
		ctx2 := t.Context()
		m2.Start(ctx2)
		t.Cleanup(m2.Stop)
		assert.Equal(t, "couch session", m2.titleFor("01TITLED0000000000"))
	})

	t.Run("set_title_validation", func(t *testing.T) {
		store := newMemStore()
		m := New(Options{Log: testLogger(), Store: store, Discover: noLive, SavedSessions: noSaved})
		ctx := t.Context()

		err := m.SetTitle(ctx, "  ", "x")
		require.ErrorIs(t, err, ErrUnknownSession)

		// oversized titles clip instead of poisoning rows
		require.NoError(t, m.SetTitle(ctx, "01A", string(make([]rune, maxTitleRunes+10))))
		assert.Len(t, store.titlesSnapshot()["01A"], maxTitleRunes)
	})

	t.Run("cached_clip_matches_stored", func(t *testing.T) {
		store := newMemStore()
		m := New(Options{Log: testLogger(), Store: store, Discover: noLive, SavedSessions: noSaved})
		ctx := t.Context()

		// clips landing inside whitespace runs are the trap: the cache must hold
		// the trimmed value the store keeps, or a restart would change the title
		title := strings.Repeat("a", maxTitleRunes-1) + "   " + strings.Repeat("b", 30)
		require.NoError(t, m.SetTitle(ctx, "01A", title))

		want := strings.Repeat("a", maxTitleRunes-1)
		assert.Equal(t, want, m.titleFor("01A"))
		assert.Equal(t, want, store.titlesSnapshot()["01A"])

		// leading spaces must reach the clip like the store's own, not be
		// trimmed away before it: the row keeps fewer runes than the input
		title = "   " + strings.Repeat("a", maxTitleRunes+10)
		require.NoError(t, m.SetTitle(ctx, "01A", title))
		want = strings.Repeat("a", maxTitleRunes-3)
		assert.Equal(t, want, m.titleFor("01A"))
		assert.Equal(t, want, store.titlesSnapshot()["01A"])

		// a restart reloads the stored row, the displayed title must not move
		m2 := New(Options{Log: testLogger(), Store: store, Discover: noLive, SavedSessions: noSaved})
		m2.Start(t.Context())
		t.Cleanup(m2.Stop)
		assert.Equal(t, want, m2.titleFor("01A"))
	})
}

func TestSetTitleIfUnset(t *testing.T) {
	t.Parallel()

	t.Run("writes_when_unset", func(t *testing.T) {
		store := newMemStore()
		m := New(Options{Log: testLogger(), Store: store, Discover: noLive, SavedSessions: noSaved})

		wrote, err := m.setTitleIfUnset(t.Context(), "01A", "auto label")
		require.NoError(t, err)
		assert.True(t, wrote)
		assert.Equal(t, "auto label", store.titlesSnapshot()["01A"])
	})

	t.Run("skips_renamed_session", func(t *testing.T) {
		store := newMemStore()
		m := New(Options{Log: testLogger(), Store: store, Discover: noLive, SavedSessions: noSaved})
		require.NoError(t, m.SetTitle(t.Context(), "01A", "human rename"))

		wrote, err := m.setTitleIfUnset(t.Context(), "01A", "auto label")
		require.NoError(t, err)
		assert.False(t, wrote)
		assert.Equal(t, "human rename", store.titlesSnapshot()["01A"])
	})

	t.Run("skips_stored_title_cold_cache", func(t *testing.T) {
		store := newMemStore()
		m := New(Options{Log: testLogger(), Store: store, Discover: noLive, SavedSessions: noSaved})
		// the row exists without ever reaching the manager cache, as after a
		// failed start seed
		require.NoError(t, store.SetSessionTitle(t.Context(), "01A", "human rename"))

		wrote, err := m.setTitleIfUnset(t.Context(), "01A", "auto label")
		require.NoError(t, err)
		assert.False(t, wrote)
		assert.Equal(t, "human rename", store.titlesSnapshot()["01A"])
	})

	t.Run("skips_cleared_session", func(t *testing.T) {
		store := newMemStore()
		m := New(Options{Log: testLogger(), Store: store, Discover: noLive, SavedSessions: noSaved})
		require.NoError(t, m.SetTitle(t.Context(), "01A", "human rename"))
		require.NoError(t, m.SetTitle(t.Context(), "01A", ""))

		// a deliberate clear stays clear, the labeler never fills it back in
		wrote, err := m.setTitleIfUnset(t.Context(), "01A", "auto label")
		require.NoError(t, err)
		assert.False(t, wrote)
		titles := store.titlesSnapshot()
		assert.Contains(t, titles, "01A") // the clear's marker row
		assert.Empty(t, titles["01A"])
	})

	t.Run("read_error_skips_write", func(t *testing.T) {
		store := newMemStore()
		flaky := &flakyTitleStore{memStore: store}
		flaky.fail.Store(true)
		m := New(Options{Log: testLogger(), Store: flaky, Discover: noLive, SavedSessions: noSaved})

		wrote, err := m.setTitleIfUnset(t.Context(), "01A", "auto label")
		require.Error(t, err)
		assert.False(t, wrote)
		assert.Empty(t, store.titlesSnapshot()) // unverifiable state must not write
	})
}

func newTestFleetWithTitles(t *testing.T, store *memStore) (*Manager, string) {
	t.Helper()
	home := testutil.IsolateHome(t)
	m := New(Options{
		Discover:      discoverAt(home),
		SavedSessions: savedAt(home),
		Log:           testLogger(),
		PollInterval:  testPoll,
		BackoffBase:   testBackoff,
		BackoffMax:    testBackoffHi,
		Store:         store,
	})
	ctx, cancel := context.WithCancel(t.Context())
	m.Start(ctx)
	t.Cleanup(func() {
		cancel()
		m.Stop()
	})
	return m, home
}
