package fleet

import (
	"context"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	fleettest "github.com/jentfoo/ajent-swarm/pkg/fleet/fleettest"
	"github.com/jentfoo/ajent-swarm/pkg/testutil"
	"github.com/jentfoo/ajent/pkg/ctl"
)

// memGroupStore is an in-memory GroupStore for manager-level tests. The
// manager touches it from handler goroutines and the start path, so every
// access locks.
type memGroupStore struct {
	mu      sync.Mutex
	groups  map[string]Group
	members map[string]string // session id -> group id
	addedAt map[string]int64  // session id -> assignment stamp, orders members
	next    int64
}

func newMemGroupStore() *memGroupStore {
	return &memGroupStore{
		groups:  make(map[string]Group),
		members: make(map[string]string),
		addedAt: make(map[string]int64),
	}
}

func (s *memGroupStore) SaveGroup(_ context.Context, g Group) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	row := g
	row.Members = nil // members are written separately, like the SQLite store
	s.groups[g.ID] = row
	return nil
}

func (s *memGroupStore) AssignSessions(_ context.Context, groupID string, sessionIDs []string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, id := range sessionIDs {
		if groupID == "" {
			delete(s.members, id)
			continue
		}
		s.members[id] = groupID
		s.next++
		s.addedAt[id] = s.next
	}
	return nil
}

func (s *memGroupStore) DeleteGroup(_ context.Context, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.groups, id)
	for sessionID, groupID := range s.members {
		if groupID == id {
			delete(s.members, sessionID)
		}
	}
	return nil
}

func (s *memGroupStore) LoadGroups(_ context.Context) ([]Group, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	out := make([]Group, 0, len(s.groups))
	for id := range s.groups {
		out = append(out, s.rowOfLocked(id))
	}
	slices.SortFunc(out, func(a, b Group) int { return int(a.CreatedAt - b.CreatedAt) })
	return out, nil
}

// rowOfLocked reads one stored record beside its membership for assertions.
// An unknown id answers a zero record.
func (s *memGroupStore) rowOfLocked(id string) Group {
	row := s.groups[id]
	row.Members = []string{}
	for sessionID, groupID := range s.members {
		if groupID == id {
			row.Members = append(row.Members, sessionID)
		}
	}
	slices.SortFunc(row.Members, func(a, b string) int {
		return int(s.addedAt[a] - s.addedAt[b])
	})
	return row
}

// rowOf reads one stored record beside its membership.
func (s *memGroupStore) rowOf(id string) Group {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.rowOfLocked(id)
}

// newGroupFleet starts a fast manager with the given group store plus one
// serving stub named parent.
func newGroupFleet(t *testing.T, gs GroupStore) (*Manager, *fleettest.Stub) {
	t.Helper()
	home := testutil.IsolateHome(t)
	m := New(Options{
		Log:          testLogger(),
		PollInterval: testPoll,
		BackoffBase:  testBackoff,
		BackoffMax:   testBackoffHi,
		GroupStore:   gs,
	})
	m.Start(t.Context())
	t.Cleanup(m.Stop)
	f := fleettest.New(t, home, fleettest.Options{SessionID: "01PARENTSESSION00000A"})
	f.SetSnapshot(ctl.State{Session: ctl.Session{ID: f.SessionID()}})
	f.WriteRegistry(t, os.Getpid(), time.Now())
	waitForState(t, m, f.SessionID(), ChildOnline)
	return m, f
}

// groupOfSession finds the registry record naming one session through the
// membership index.
func groupOfSession(t *testing.T, m *Manager, sessionID string) (Group, bool) {
	t.Helper()
	m.mu.Lock()
	id := m.groupOf[sessionID]
	m.mu.Unlock()
	if id == "" {
		return Group{}, false
	}
	return m.Group(id)
}

// ptr builds one optional patch field from a plain value.
func ptr[T any](v T) *T { return &v }

// endStub ends one stub's run and waits for its listing row to read exited.
func endStub(t *testing.T, m *Manager, f *fleettest.Stub) {
	t.Helper()
	f.Exit("done")
	require.Eventually(t, func() bool {
		for _, st := range m.Sessions() {
			if st.SessionID == f.SessionID() {
				return st.State == ChildExited
			}
		}
		return false
	}, 2*time.Second, testPoll)
}

// addChainRow registers one chain record without starting its pump, so group
// tests script links deterministically.
func addChainRow(m *Manager, id, parent, child string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.chains[id] = &chainRun{seq: m.nextChainSeqLocked(), ch: Chain{
		ID: id, ParentID: parent, ChildID: child, State: ChainDone,
	}}
}

func TestGroupWith(t *testing.T) {
	t.Run("creates_a_group", func(t *testing.T) {
		store := newMemGroupStore()
		m, parent := newGroupFleet(t, store)
		child := chainStub(t, m, "01CHILDSESSION00000B")

		g, err := m.GroupWith(t.Context(), parent.SessionID(), child.SessionID())
		require.NoError(t, err)
		assert.Empty(t, g.Name) // auto groups start unnamed
		assert.Equal(t, 1, g.Color)
		assert.ElementsMatch(t,
			[]string{parent.SessionID(), child.SessionID()}, g.Members)

		// the row and its membership persisted together
		row := store.rowOf(g.ID)
		assert.ElementsMatch(t,
			[]string{parent.SessionID(), child.SessionID()}, row.Members)
	})

	t.Run("joins_in_both_directions", func(t *testing.T) {
		store := newMemGroupStore()
		m, parent := newGroupFleet(t, store)
		child := chainStub(t, m, "01CHILDSESSION00000B")
		_, err := m.GroupWith(t.Context(), parent.SessionID(), child.SessionID())
		require.NoError(t, err)

		// an ungrouped anchor joins the grouped side
		third := chainStub(t, m, "01THIRDSESSION000000C")
		g, err := m.GroupWith(t.Context(), third.SessionID(), parent.SessionID())
		require.NoError(t, err)
		assert.ElementsMatch(t, []string{
			parent.SessionID(), child.SessionID(), third.SessionID()}, g.Members)

		// a grouped anchor absorbs the ungrouped session
		fourth := chainStub(t, m, "01FOURTHSESSION00000D")
		g, err = m.GroupWith(t.Context(), parent.SessionID(), fourth.SessionID())
		require.NoError(t, err)
		assert.ElementsMatch(t, []string{
			parent.SessionID(), child.SessionID(), third.SessionID(),
			fourth.SessionID()}, g.Members)

		assert.Len(t, store.rowOf(g.ID).Members, 4) // every join wrote through
	})

	t.Run("merge_keeps_the_named_anchor", func(t *testing.T) {
		store := newMemGroupStore()
		m, parent := newGroupFleet(t, store)
		child := chainStub(t, m, "01CHILDSESSION00000B")
		first, err := m.GroupWith(t.Context(), parent.SessionID(), child.SessionID())
		require.NoError(t, err)
		_, err = m.UpdateGroup(t.Context(), first.ID, GroupPatch{Name: ptr("the task"), Color: ptr(2)})
		require.NoError(t, err)

		x := chainStub(t, m, "01FIFTHSESSION000000E")
		y := chainStub(t, m, "01SIXTHSESSION0000000F")
		second, err := m.GroupWith(t.Context(), x.SessionID(), y.SessionID())
		require.NoError(t, err)

		g, err := m.GroupWith(t.Context(), parent.SessionID(), x.SessionID())
		require.NoError(t, err)
		assert.Equal(t, first.ID, g.ID) // the anchor's group survives
		assert.Equal(t, "the task", g.Name)
		assert.Equal(t, 2, g.Color)
		assert.ElementsMatch(t, []string{
			parent.SessionID(), child.SessionID(), x.SessionID(), y.SessionID()}, g.Members)

		// the merged source is gone everywhere
		_, ok := m.Group(second.ID)
		assert.False(t, ok)
		assert.Empty(t, store.rowOf(second.ID).Members)
	})

	t.Run("unnamed_anchor_adopts_the_other", func(t *testing.T) {
		store := newMemGroupStore()
		m, parent := newGroupFleet(t, store)
		child := chainStub(t, m, "01CHILDSESSION00000B")
		first, err := m.GroupWith(t.Context(), parent.SessionID(), child.SessionID())
		require.NoError(t, err)

		x := chainStub(t, m, "01FIFTHSESSION000000E")
		y := chainStub(t, m, "01SIXTHSESSION0000000F")
		second, err := m.GroupWith(t.Context(), x.SessionID(), y.SessionID())
		require.NoError(t, err)
		_, err = m.UpdateGroup(t.Context(), second.ID, GroupPatch{Name: ptr("user named"), Color: ptr(5)})
		require.NoError(t, err)

		g, err := m.GroupWith(t.Context(), parent.SessionID(), x.SessionID())
		require.NoError(t, err)
		assert.Equal(t, first.ID, g.ID) // the anchor's group survives
		assert.Equal(t, "user named", g.Name)
		assert.Equal(t, 5, g.Color)

		_, ok := m.Group(second.ID)
		assert.False(t, ok)
	})

	t.Run("same_group_answers_without_a_write", func(t *testing.T) {
		store := newMemGroupStore()
		m, parent := newGroupFleet(t, store)
		child := chainStub(t, m, "01CHILDSESSION00000B")
		first, err := m.GroupWith(t.Context(), parent.SessionID(), child.SessionID())
		require.NoError(t, err)

		again, err := m.GroupWith(t.Context(), child.SessionID(), parent.SessionID())
		require.NoError(t, err)
		assert.Equal(t, first.UpdatedAt, again.UpdatedAt)
		assert.Equal(t, first.UpdatedAt, store.rowOf(first.ID).UpdatedAt) // nothing wrote through
	})

	t.Run("refuses_self_and_unknown_sessions", func(t *testing.T) {
		m, parent := newGroupFleet(t, nil)

		_, err := m.GroupWith(t.Context(), parent.SessionID(), parent.SessionID())
		require.ErrorIs(t, err, ErrGroupInvalid)

		_, err = m.GroupWith(t.Context(), parent.SessionID(), "01MISSING000000000")
		require.ErrorIs(t, err, ErrUnknownSession)
	})

	t.Run("refuses_two_ended_sessions", func(t *testing.T) {
		m, parent := newGroupFleet(t, nil)
		child := chainStub(t, m, "01CHILDSESSION00000B")
		endStub(t, m, child)
		endStub(t, m, parent)

		// the listing keeps both rows, but a group over two ended sessions
		// would dissolve in the same breath
		_, err := m.GroupWith(t.Context(), parent.SessionID(), child.SessionID())
		require.ErrorIs(t, err, ErrGroupInvalid)
		_, ok := groupOfSession(t, m, parent.SessionID())
		assert.False(t, ok)
	})

	t.Run("refuses_past_the_cap", func(t *testing.T) {
		m, parent := newGroupFleet(t, nil)
		child := chainStub(t, m, "01CHILDSESSION00000B")
		m.mu.Lock()
		for i := range maxGroups {
			m.newGroupLocked([]string{"01FILLER0000000" + string(rune('a'+i))})
		}
		m.mu.Unlock()

		_, err := m.GroupWith(t.Context(), parent.SessionID(), child.SessionID())
		require.ErrorIs(t, err, ErrTooManyGroups)
	})

	t.Run("dead_groups_reclaim_before_the_cap_counts", func(t *testing.T) {
		m, parent := newGroupFleet(t, nil)
		child := chainStub(t, m, "01CHILDSESSION00000B")
		m.groupsAdopted.Store(true)
		m.mu.Lock()
		for i := range maxGroups {
			m.newGroupLocked([]string{"01GONE000000000" + string(rune('a'+i))}) // no listing row
		}
		m.mu.Unlock()

		// the sweep has not run, yet the ended registry never crowds out a live one
		_, err := m.GroupWith(t.Context(), parent.SessionID(), child.SessionID())
		require.NoError(t, err)
	})
}

func TestGroupChainInherit(t *testing.T) {
	t.Run("parent_grouped_takes_the_child", func(t *testing.T) {
		m, parent := newGroupFleet(t, nil)
		child := chainStub(t, m, "01CHILDSESSION00000B")
		mate := chainStub(t, m, "01THIRDSESSION000000C")

		g, err := m.GroupWith(t.Context(), parent.SessionID(), mate.SessionID())
		require.NoError(t, err)

		addChainRow(m, "chn_1", parent.SessionID(), child.SessionID())
		m.inheritChainGroup(parent.SessionID(), child.SessionID())

		got, ok := groupOfSession(t, m, child.SessionID())
		require.True(t, ok)
		assert.Equal(t, g.ID, got.ID)
		assert.ElementsMatch(t, []string{
			parent.SessionID(), mate.SessionID(), child.SessionID()}, got.Members)
	})

	t.Run("parent_ungrouped_opens_one", func(t *testing.T) {
		store := newMemGroupStore()
		m, parent := newGroupFleet(t, store)
		child := chainStub(t, m, "01CHILDSESSION00000B")

		addChainRow(m, "chn_1", parent.SessionID(), child.SessionID())
		m.inheritChainGroup(parent.SessionID(), child.SessionID())

		got, ok := groupOfSession(t, m, child.SessionID())
		require.True(t, ok)
		assert.Empty(t, got.Name)
		assert.ElementsMatch(t,
			[]string{parent.SessionID(), child.SessionID()}, got.Members)

		row := store.rowOf(got.ID)
		assert.ElementsMatch(t,
			[]string{parent.SessionID(), child.SessionID()}, row.Members)
	})

	t.Run("descendants_follow_and_mates_stay", func(t *testing.T) {
		m, parent := newGroupFleet(t, nil)
		child := chainStub(t, m, "01CHILDSESSION00000B")
		deep := chainStub(t, m, "01THIRDSESSION000000C")
		mate := chainStub(t, m, "01FOURTHSESSION00000D")
		witness := chainStub(t, m, "01FIFTHSESSION000000E")

		g, err := m.GroupWith(t.Context(), parent.SessionID(), mate.SessionID())
		require.NoError(t, err)
		deepGroup, err := m.GroupWith(t.Context(), deep.SessionID(), witness.SessionID())
		require.NoError(t, err)

		addChainRow(m, "chn_1", parent.SessionID(), child.SessionID())
		addChainRow(m, "chn_2", child.SessionID(), deep.SessionID())
		m.inheritChainGroup(parent.SessionID(), child.SessionID())

		got, ok := groupOfSession(t, m, deep.SessionID())
		require.True(t, ok)
		assert.Equal(t, g.ID, got.ID) // the user-grouped descendant follows too
		assert.ElementsMatch(t, []string{
			parent.SessionID(), mate.SessionID(), child.SessionID(),
			deep.SessionID()}, got.Members)

		// deep's former groupmate stays behind in its own group
		left, ok := m.Group(deepGroup.ID)
		require.True(t, ok)
		assert.Equal(t, []string{witness.SessionID()}, left.Members)
	})

	t.Run("create_chain_opens_a_group", func(t *testing.T) {
		m, parent := newChainFleet(t)
		child := chainStub(t, m, "01CHILDSESSION00000B")

		_, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)

		require.Eventually(t, func() bool {
			g, ok := groupOfSession(t, m, child.SessionID())
			return ok && slices.Contains(g.Members, parent.SessionID())
		}, 2*time.Second, testPoll)
	})
}

func TestGroupUpdate(t *testing.T) {
	t.Run("renames_recolors_and_clears", func(t *testing.T) {
		store := newMemGroupStore()
		m, parent := newGroupFleet(t, store)
		child := chainStub(t, m, "01CHILDSESSION00000B")
		g, err := m.GroupWith(t.Context(), parent.SessionID(), child.SessionID())
		require.NoError(t, err)

		updated, err := m.UpdateGroup(t.Context(), g.ID, GroupPatch{Name: ptr("  the task  "), Color: ptr(3)})
		require.NoError(t, err)
		assert.Equal(t, "the task", updated.Name) // trimmed like a title
		assert.Equal(t, 3, updated.Color)
		assert.Equal(t, updated, store.rowOf(g.ID)) // the row wrote through whole

		updated, err = m.UpdateGroup(t.Context(), g.ID, GroupPatch{Name: ptr("")})
		require.NoError(t, err)
		assert.Empty(t, updated.Name)
		assert.Equal(t, 3, updated.Color) // an untouched field stays
	})

	t.Run("clips_overlong_names", func(t *testing.T) {
		m, parent := newGroupFleet(t, nil)
		child := chainStub(t, m, "01CHILDSESSION00000B")
		g, err := m.GroupWith(t.Context(), parent.SessionID(), child.SessionID())
		require.NoError(t, err)

		updated, err := m.UpdateGroup(t.Context(), g.ID, GroupPatch{Name: ptr(strings.Repeat("é", 80))})
		require.NoError(t, err)
		assert.Len(t, []rune(updated.Name), maxGroupNameRunes)
	})

	t.Run("refused_patches_write_nothing", func(t *testing.T) {
		store := newMemGroupStore()
		m, parent := newGroupFleet(t, store)
		child := chainStub(t, m, "01CHILDSESSION00000B")
		g, err := m.GroupWith(t.Context(), parent.SessionID(), child.SessionID())
		require.NoError(t, err)
		before := store.rowOf(g.ID)

		_, err = m.UpdateGroup(t.Context(), g.ID, GroupPatch{})
		require.ErrorIs(t, err, ErrGroupInvalid)
		_, err = m.UpdateGroup(t.Context(), g.ID, GroupPatch{Name: ptr("x"), Color: ptr(0)})
		require.ErrorIs(t, err, ErrGroupInvalid)
		_, err = m.UpdateGroup(t.Context(), g.ID, GroupPatch{Name: ptr("x"), Color: ptr(paletteSize + 1)})
		require.ErrorIs(t, err, ErrGroupInvalid)
		assert.Equal(t, before, store.rowOf(g.ID))

		_, err = m.UpdateGroup(t.Context(), "grp_missing", GroupPatch{Name: ptr("x")})
		require.ErrorIs(t, err, ErrGroupNotFound)
	})
}

func TestGroupPrune(t *testing.T) {
	t.Run("all_ended_dissolves", func(t *testing.T) {
		store := newMemGroupStore()
		m, parent := newGroupFleet(t, store)
		child := chainStub(t, m, "01CHILDSESSION00000B")

		g, err := m.GroupWith(t.Context(), parent.SessionID(), child.SessionID())
		require.NoError(t, err)

		endStub(t, m, child)
		endStub(t, m, parent)
		m.groupsAdopted.Store(true)
		m.mu.Lock()
		m.pruneGroupsLocked()
		m.mu.Unlock()

		_, ok := m.Group(g.ID)
		assert.False(t, ok)
		assert.Empty(t, store.rowOf(g.ID).Members)
	})

	t.Run("one_live_member_persists", func(t *testing.T) {
		m, parent := newGroupFleet(t, nil)
		child := chainStub(t, m, "01CHILDSESSION00000B")

		g, err := m.GroupWith(t.Context(), parent.SessionID(), child.SessionID())
		require.NoError(t, err)

		endStub(t, m, child)
		m.groupsAdopted.Store(true)
		m.mu.Lock()
		m.pruneGroupsLocked()
		m.mu.Unlock()

		_, ok := m.Group(g.ID) // the live member keeps the group by design
		assert.True(t, ok)
	})

	t.Run("unknown_members_wait_out_the_grace", func(t *testing.T) {
		m, _ := newGroupFleet(t, nil)

		// a membership row naming no listed session: unknown until discovery settles
		var g Group
		m.mu.Lock()
		g = m.newGroupLocked([]string{"01UNKNOWN00000000"}).snapshot()
		m.mu.Unlock()

		m.groupsAdopted.Store(false)
		m.mu.Lock()
		m.pruneGroupsLocked()
		m.mu.Unlock()
		_, ok := m.Group(g.ID)
		assert.True(t, ok)

		m.groupsAdopted.Store(true)
		m.mu.Lock()
		m.pruneGroupsLocked()
		m.mu.Unlock()
		_, ok = m.Group(g.ID)
		assert.False(t, ok)
	})

	t.Run("remove_emptying_the_group_reclaims_it", func(t *testing.T) {
		m, parent := newGroupFleet(t, nil)
		child := chainStub(t, m, "01CHILDSESSION00000B")

		g, err := m.GroupWith(t.Context(), parent.SessionID(), child.SessionID())
		require.NoError(t, err)
		require.NoError(t, m.RemoveFromGroup(t.Context(), child.SessionID()))
		_, ok := m.Group(g.ID) // the live member still holds it
		require.True(t, ok)
		require.NoError(t, m.RemoveFromGroup(t.Context(), parent.SessionID()))

		_, ok = m.Group(g.ID)
		assert.False(t, ok)
	})
}

func TestGroupFactsFold(t *testing.T) {
	t.Run("listing_and_attention_carry_the_facts", func(t *testing.T) {
		m, parent := newChainFleet(t)
		child := chainStub(t, m, "01CHILDSESSION00000B")

		g, err := m.GroupWith(t.Context(), parent.SessionID(), child.SessionID())
		require.NoError(t, err)
		_, err = m.UpdateGroup(t.Context(), g.ID, GroupPatch{Name: ptr("the task"), Color: ptr(3)})
		require.NoError(t, err)

		for _, st := range m.Sessions() {
			if st.SessionID != parent.SessionID() && st.SessionID != child.SessionID() {
				continue
			}
			assert.Equal(t, g.ID, st.GroupID)
			assert.Equal(t, "the task", st.GroupName)
			assert.Equal(t, 3, st.GroupColor)
		}
		for _, row := range m.Attention() {
			if row.SessionID != parent.SessionID() && row.SessionID != child.SessionID() {
				continue
			}
			assert.Equal(t, g.ID, row.GroupID)
			assert.Equal(t, "the task", row.GroupName)
			assert.Equal(t, 3, row.GroupColor)
		}
	})

	t.Run("fully_ended_group_folds_nothing", func(t *testing.T) {
		m, parent := newChainFleet(t)
		child := chainStub(t, m, "01CHILDSESSION00000B")

		_, err := m.GroupWith(t.Context(), parent.SessionID(), child.SessionID())
		require.NoError(t, err)

		endStub(t, m, child)
		endStub(t, m, parent)
		m.groupsAdopted.Store(true)

		for _, st := range m.Sessions() {
			if st.SessionID != parent.SessionID() && st.SessionID != child.SessionID() {
				continue
			}
			assert.Empty(t, st.GroupID)
			assert.Zero(t, st.GroupColor)
		}
	})
}

func TestGroupPersistence(t *testing.T) {
	store := newMemGroupStore()
	m1, parent := newGroupFleet(t, store)
	child := chainStub(t, m1, "01CHILDSESSION00000B")

	g, err := m1.GroupWith(t.Context(), parent.SessionID(), child.SessionID())
	require.NoError(t, err)
	_, err = m1.UpdateGroup(t.Context(), g.ID, GroupPatch{Name: ptr("kept name"), Color: ptr(4)})
	require.NoError(t, err)
	m1.Stop()

	// a fresh manager over the same store loads its groups at Start
	m2 := New(Options{
		Log: testLogger(), PollInterval: testPoll,
		BackoffBase: testBackoff, BackoffMax: testBackoffHi,
		GroupStore: store,
	})
	m2.Start(t.Context())
	t.Cleanup(m2.Stop)

	rows, err := store.LoadGroups(t.Context())
	require.NoError(t, err)
	require.Len(t, rows, 1)
	assert.Equal(t, g.ID, rows[0].ID)
	assert.Equal(t, "kept name", rows[0].Name)
	assert.Equal(t, 4, rows[0].Color)
	assert.ElementsMatch(t,
		[]string{parent.SessionID(), child.SessionID()}, rows[0].Members)

	// the membership index answers reads too
	got, ok := groupOfSession(t, m2, child.SessionID())
	require.True(t, ok)
	assert.Equal(t, g.ID, got.ID)
	assert.Equal(t, "kept name", got.Name)
}
