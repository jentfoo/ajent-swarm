package fleet

import (
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	fleettest "github.com/jentfoo/ajent-swarm/pkg/fleet/fleettest"
	"github.com/jentfoo/ajent-swarm/pkg/testutil"
	"github.com/jentfoo/ajent/pkg/ctl"
	"github.com/jentfoo/ajent/pkg/llm"
	"github.com/jentfoo/ajent/pkg/session"
)

// newParkFleet starts a manager whose park window is tuned for tests.
func newParkFleet(t *testing.T, window time.Duration) (*Manager, *fleettest.Stub) {
	t.Helper()
	home := testutil.IsolateDir(t)
	m := New(Options{
		Log:            testLogger(),
		Discover:       discoverAt(home),
		SavedSessions:  savedAt(home),
		PollInterval:   testPoll,
		BackoffBase:    testBackoff,
		BackoffMax:     testBackoffHi,
		ParkIdleWindow: window,
		Store:          newMemStore(),
	})
	m.Start(t.Context())
	t.Cleanup(m.Stop)
	f := fleettest.New(t, home, fleettest.Options{SessionID: "01PARKSESSION000000"})
	f.SetSnapshot(ctl.State{Session: ctl.Session{ID: f.SessionID()}})
	f.WriteRegistry(t, os.Getpid(), time.Now())
	waitForState(t, m, f.SessionID(), ChildOnline)
	return m, f
}

// submittedLines reads every submit the stub served.
func submittedLines(f *fleettest.Stub) []string {
	var lines []string
	for _, req := range f.Received() {
		if req.Method != ctl.MethodSubmit {
			continue
		}
		var p ctl.SubmitParams
		if json.Unmarshal(req.Params, &p) == nil {
			lines = append(lines, p.Line)
		}
	}
	return lines
}

// waitForRunning blocks until the listing row reports the session's busy flag.
func waitForRunning(t *testing.T, m *Manager, f *fleettest.Stub, running bool) {
	t.Helper()
	require.Eventually(t, func() bool {
		for _, s := range m.Sessions() {
			if s.SessionID == f.SessionID() {
				return s.Running == running
			}
		}
		return false
	}, 2*time.Second, testPoll)
}

// newProviderFleet pins AJENT_HOME, starts a manager and binds one serving
// stub reporting the given model key, ready for provider-scoped gate tests.
func newProviderFleet(t *testing.T, window time.Duration,
	sessionID, token, model string) (*Manager, string, *fleettest.Stub) {
	t.Helper()
	home := testutil.IsolateDir(t)
	m := New(Options{
		Log:            testLogger(),
		Discover:       discoverAt(home),
		SavedSessions:  savedAt(home),
		PollInterval:   testPoll,
		BackoffBase:    testBackoff,
		BackoffMax:     testBackoffHi,
		ParkIdleWindow: window,
		Store:          newMemStore(),
	})
	m.Start(t.Context())
	t.Cleanup(m.Stop)

	f := fleettest.New(t, home, fleettest.Options{SessionID: sessionID, Token: token})
	f.SetSnapshot(ctl.State{
		Session: ctl.Session{ID: f.SessionID()},
		Model:   ctl.ModelState{Key: model},
	})
	f.WriteRegistry(t, os.Getpid(), time.Now())
	waitForState(t, m, f.SessionID(), ChildOnline)
	return m, home, f
}

// bindProviderStub adds a second serving stub to an existing fleet's home.
func bindProviderStub(t *testing.T, m *Manager, home, sessionID, token, model string) *fleettest.Stub {
	t.Helper()
	f := fleettest.New(t, home, fleettest.Options{SessionID: sessionID, Token: token})
	f.SetSnapshot(ctl.State{
		Session: ctl.Session{ID: f.SessionID()},
		Model:   ctl.ModelState{Key: model},
	})
	f.WriteRegistry(t, os.Getpid(), time.Now())
	waitForState(t, m, f.SessionID(), ChildOnline)
	return f
}

// startParkFleetAt starts a manager over an existing isolated home with the
// persistence seam bound, so restart tests share one store across managers.
func startParkFleetAt(t *testing.T, store *memStore, window time.Duration, home string) *Manager {
	t.Helper()
	m := New(Options{
		Log:            testLogger(),
		Discover:       discoverAt(home),
		SavedSessions:  savedAt(home),
		PollInterval:   testPoll,
		BackoffBase:    testBackoff,
		BackoffMax:     testBackoffHi,
		ParkIdleWindow: window,
		Store:          store,
	})
	m.Start(t.Context())
	t.Cleanup(m.Stop)
	return m
}

// newChainParkFleet binds two serving stubs on separate providers over one
// fast manager, so a busy parent never masks the child's own provider gate
// while chain holds and park flushes interact.
func newChainParkFleet(t *testing.T) (*Manager, *fleettest.Stub, *fleettest.Stub) {
	t.Helper()
	home := testutil.IsolateDir(t)
	m := New(Options{
		Log:            testLogger(),
		Discover:       discoverAt(home),
		SavedSessions:  savedAt(home),
		PollInterval:   testPoll,
		BackoffBase:    testBackoff,
		BackoffMax:     testBackoffHi,
		ParkIdleWindow: chainWindow,
		ChainPoll:      chainTickEvery,
		Store:          newMemStore(),
	})
	m.Start(t.Context())
	t.Cleanup(m.Stop)
	parent := fleettest.New(t, home, fleettest.Options{
		SessionID: "01CHAINPARKPARENT000", Token: "tok-parent",
	})
	parent.SetSnapshot(ctl.State{
		Session: ctl.Session{ID: parent.SessionID()},
		Model:   ctl.ModelState{Key: "anthropic/claude-test"},
	})
	parent.WriteRegistry(t, os.Getpid(), time.Now())
	waitForState(t, m, parent.SessionID(), ChildOnline)
	child := bindProviderStub(t, m, home, "01CHAINPARKCHILD0000", "tok-child", "openai/gpt-test")
	return m, parent, child
}

// newBackoffActor builds a manager-connected actor that never dialed, over a
// park store seeded with the given lines: the view is unseeded, standing in
// for the reconnect wait a recreated session's parks land in. A short park
// window lets the queue flush once the test connects the actor.
func newBackoffActor(t *testing.T, lines ...string) (*sessionActor, *fleettest.Stub, *memStore) {
	t.Helper()
	const sid = "01PARKBACKOFF000000"
	home := testutil.IsolateDir(t)
	store := newMemStore()
	for _, line := range lines {
		_, err := store.SavePark(t.Context(), ParkedPrompt{SessionID: sid, Line: line, QueuedAt: time.Now()})
		require.NoError(t, err)
	}
	f := fleettest.New(t, home, fleettest.Options{SessionID: sid, Token: "tok-backoff"})
	f.SetSnapshot(ctl.State{
		Session: ctl.Session{ID: f.SessionID()},
		Model:   ctl.ModelState{Key: "anthropic/claude-test"},
	})
	first, second := stubEntries()
	f.WriteTranscript(t, first, second)
	inst := ctl.Instance{
		SessionID: f.SessionID(), Token: "tok-backoff", PID: os.Getpid(), Socket: f.Path(),
	}
	m := New(Options{
		Log:            testLogger(),
		Discover:       func() ([]ctl.Instance, error) { return []ctl.Instance{inst}, nil },
		PollInterval:   time.Hour, // the watch idles: the test goroutine drives the actor
		BackoffBase:    testBackoff,
		BackoffMax:     testBackoffHi,
		ParkIdleWindow: 50 * time.Millisecond,
		Store:          store,
	})
	m.Start(t.Context())
	t.Cleanup(m.Stop)
	a := newSessionActor(m, inst)
	t.Cleanup(a.closeConn)
	return a, f, store
}

func TestParkPersistence(t *testing.T) {
	t.Parallel()
	t.Run("parked_lines_survive_restart", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		store := newMemStore()
		f := chainPersistStub(t, home, "01PARKSESSION000000", "park.jsonl")

		m1 := startParkFleetAt(t, store, time.Hour, home) // hold the flush past the stop
		waitForState(t, m1, f.SessionID(), ChildOnline)
		require.NoError(t, m1.QueueSubmit(t.Context(), f.SessionID(),
			ctl.SubmitParams{Line: "later", PendingID: "p1"}))
		require.Eventually(t, func() bool { return len(store.allParks()) == 1 }, time.Second, testPoll)

		m1.Stop()

		// the restart re-adopts the session and its queue, a short window lets it flush
		m2 := startParkFleetAt(t, store, 50*time.Millisecond, home)
		waitForState(t, m2, f.SessionID(), ChildOnline)
		require.Eventually(t, func() bool { return len(submittedLines(f)) == 1 },
			2*time.Second, testPoll)

		lines := submittedLines(f)
		assert.Equal(t, "later", lines[0])
		// the row drains once the delivery lands, a second restart never resubmits it
		require.Eventually(t, func() bool { return len(store.allParks()) == 0 },
			2*time.Second, testPoll)
	})

	t.Run("restart_recall_pops_the_stored_row", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		store := newMemStore()
		f := chainPersistStub(t, home, "01PARKSESSION000000", "park.jsonl")

		m1 := startParkFleetAt(t, store, time.Hour, home) // hold the flush past the stop
		waitForState(t, m1, f.SessionID(), ChildOnline)
		require.NoError(t, m1.QueueSubmit(t.Context(), f.SessionID(),
			ctl.SubmitParams{Line: "held", PendingID: "p1"}))
		require.Eventually(t, func() bool { return len(store.allParks()) == 1 }, time.Second, testPoll)
		m1.Stop()

		m2 := startParkFleetAt(t, store, time.Hour, home) // keep holding, read it back
		waitForState(t, m2, f.SessionID(), ChildOnline)
		params, ok, err := m2.QueueRecall(t.Context(), f.SessionID(), "")
		require.NoError(t, err)
		assert.True(t, ok)
		assert.Equal(t, "held", params.Line)
		// the recalled row is gone, nothing resubmits it after another restart
		require.Eventually(t, func() bool { return len(store.allParks()) == 0 }, time.Second, testPoll)
	})

	t.Run("exit_after_restart_clears_stored_rows", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		store := newMemStore()
		f := chainPersistStub(t, home, "01PARKSESSION000000", "park.jsonl")

		m1 := startParkFleetAt(t, store, time.Hour, home) // hold the flush past the stop
		waitForState(t, m1, f.SessionID(), ChildOnline)
		require.NoError(t, m1.QueueSubmit(t.Context(), f.SessionID(), ctl.SubmitParams{Line: "never"}))
		require.Eventually(t, func() bool { return len(store.allParks()) == 1 }, time.Second, testPoll)
		m1.Stop()

		m2 := startParkFleetAt(t, store, time.Hour, home) // keep holding past the exit
		waitForState(t, m2, f.SessionID(), ChildOnline)
		f.Exit("done")
		waitForState(t, m2, f.SessionID(), ChildExited)
		assert.Empty(t, store.allParks()) // nothing can flush past an exit, rows go with it
	})
}

func TestPark(t *testing.T) {
	t.Parallel()
	t.Run("idle_session_waits_out_one_window", func(t *testing.T) {
		t.Parallel()
		m, f := newParkFleet(t, 50*time.Millisecond)
		// no known activity, but the park itself still lives one window so the
		// queued state is observable and recallable
		require.NoError(t, m.QueueSubmit(t.Context(), f.SessionID(), ctl.SubmitParams{Line: "hello"}))
		require.Never(t, func() bool { return len(submittedLines(f)) > 0 }, 25*time.Millisecond, 5*time.Millisecond)
		require.Eventually(t, func() bool {
			return len(submittedLines(f)) == 1
		}, 2*time.Second, testPoll)
	})

	t.Run("busy_session_waits_for_quiet", func(t *testing.T) {
		t.Parallel()
		m, f := newParkFleet(t, 50*time.Millisecond)
		f.Broadcast(ctl.EventTurnStart, nil)
		waitForRunning(t, m, f, true) // the park must arm against the live turn
		require.NoError(t, m.QueueSubmit(t.Context(), f.SessionID(), ctl.SubmitParams{Line: "later"}))
		f.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})

		// the flush only lands once the turn end has aged past the window
		require.Never(t, func() bool { return len(submittedLines(f)) > 0 }, 25*time.Millisecond, 5*time.Millisecond)
		require.Eventually(t, func() bool {
			return len(submittedLines(f)) == 1
		}, 2*time.Second, testPoll)
	})

	t.Run("parked_facts_reach_the_digest", func(t *testing.T) {
		t.Parallel()
		m, f := newParkFleet(t, time.Hour)   // hold the flush, read the digest
		f.Broadcast(ctl.EventTurnStart, nil) // busy: the row reads working
		require.NoError(t, m.QueueSubmit(t.Context(), f.SessionID(), ctl.SubmitParams{Line: "queued prompt"}))

		rows := m.Sessions()
		require.Eventually(t, func() bool {
			rows = m.Sessions()
			for _, s := range rows {
				if s.SessionID == f.SessionID() {
					return s.Parked == 1
				}
			}
			return false
		}, 2*time.Second, testPoll)
		for _, s := range rows {
			if s.SessionID == f.SessionID() {
				assert.Equal(t, "queued prompt", s.ParkedPrompt)
				assert.Positive(t, s.ParkedAt)
			}
		}

		digest := m.Attention()
		require.Len(t, digest, 1)
		assert.Equal(t, AttentionWorking, digest[0].Kind)
		assert.Equal(t, "queued: queued prompt", digest[0].Reason)
	})

	t.Run("parked_rows_reach_snapshot_and_init", func(t *testing.T) {
		t.Parallel()
		m, f := newParkFleet(t, time.Hour) // hold the flush, read the payloads
		require.NoError(t, m.QueueSubmit(t.Context(), f.SessionID(),
			ctl.SubmitParams{Line: "queued prompt", PendingID: "p1"}))
		require.NoError(t, m.QueueSubmit(t.Context(), f.SessionID(),
			ctl.SubmitParams{Line: "secret: hunter2", PendingID: "p2"}))

		st, err := m.Snapshot(t.Context(), f.SessionID())
		require.NoError(t, err)
		assert.Equal(t, []ctl.QueueRow{
			{ID: "p1", Text: "queued prompt"},
			{ID: "p2"}, // secrets redact to their id
		}, st.ParkedRows)

		// a freshly subscribing client learns the same list through its init
		frames := make(chan []byte, 4)
		sub, err := m.Subscribe(f.SessionID(), func(b []byte) { frames <- b }, func() {})
		require.NoError(t, err)
		t.Cleanup(func() { m.Unsubscribe(sub) })
		select {
		case raw := <-frames:
			var frame InitFrame
			require.NoError(t, json.Unmarshal(raw, &frame))
			assert.Equal(t, st.ParkedRows, frame.State.ParkedRows)
		case <-time.After(2 * time.Second):
			t.Fatal("no init frame arrived")
		}
	})

	t.Run("recall_pops_the_newest", func(t *testing.T) {
		t.Parallel()
		m, f := newParkFleet(t, time.Hour)
		f.Broadcast(ctl.EventTurnStart, nil) // hold the flush behind a live turn
		waitForRunning(t, m, f, true)
		require.NoError(t, m.QueueSubmit(t.Context(), f.SessionID(), ctl.SubmitParams{Line: "first"}))
		require.NoError(t, m.QueueSubmit(t.Context(), f.SessionID(), ctl.SubmitParams{Line: "second"}))

		params, ok, err := m.QueueRecall(t.Context(), f.SessionID(), "")
		require.NoError(t, err)
		assert.True(t, ok)
		assert.Equal(t, "second", params.Line)

		_, ok, err = m.QueueRecall(t.Context(), f.SessionID(), "")
		require.NoError(t, err)
		assert.True(t, ok) // "first" is still parked

		_, ok, err = m.QueueRecall(t.Context(), f.SessionID(), "")
		require.NoError(t, err)
		assert.False(t, ok) // drained
	})

	t.Run("recall_pops_the_named_row", func(t *testing.T) {
		t.Parallel()
		m, f := newParkFleet(t, time.Hour)
		f.Broadcast(ctl.EventTurnStart, nil) // hold the flush behind a live turn
		waitForRunning(t, m, f, true)
		require.NoError(t, m.QueueSubmit(t.Context(), f.SessionID(),
			ctl.SubmitParams{Line: "first", PendingID: "p1"}))
		require.NoError(t, m.QueueSubmit(t.Context(), f.SessionID(),
			ctl.SubmitParams{Line: "second", PendingID: "p2"}))

		// the named park leaves, its newer neighbor stays parked
		params, ok, err := m.QueueRecall(t.Context(), f.SessionID(), "p1")
		require.NoError(t, err)
		assert.True(t, ok)
		assert.Equal(t, "first", params.Line)
		assert.Equal(t, "p1", params.PendingID)

		// an unknown id recalls nothing, it never falls back to the newest
		params, ok, err = m.QueueRecall(t.Context(), f.SessionID(), "nobody")
		require.NoError(t, err)
		assert.False(t, ok)
		assert.Empty(t, params.Line)

		// the idless form still pops the newest survivor
		params, ok, err = m.QueueRecall(t.Context(), f.SessionID(), "")
		require.NoError(t, err)
		assert.True(t, ok)
		assert.Equal(t, "second", params.Line)
	})

	t.Run("cap_refuses_extra_lines", func(t *testing.T) {
		t.Parallel()
		m, f := newParkFleet(t, time.Hour)
		f.Broadcast(ctl.EventTurnStart, nil) // hold the flush behind a live turn
		waitForRunning(t, m, f, true)
		for range maxParked {
			require.NoError(t, m.QueueSubmit(t.Context(), f.SessionID(), ctl.SubmitParams{Line: "x"}))
		}
		err := m.QueueSubmit(t.Context(), f.SessionID(), ctl.SubmitParams{Line: "one too many"})
		require.Error(t, err)
		var ce *ctl.Error
		require.ErrorAs(t, err, &ce)
		assert.Equal(t, ctl.CodeBadRequest, ce.Code)
	})

	t.Run("exit_clears_parked_lines", func(t *testing.T) {
		t.Parallel()
		m, f := newParkFleet(t, time.Hour)
		f.Broadcast(ctl.EventTurnStart, nil) // hold the flush behind a live turn
		waitForRunning(t, m, f, true)
		require.NoError(t, m.QueueSubmit(t.Context(), f.SessionID(), ctl.SubmitParams{Line: "never"}))
		f.Exit("done")
		waitForState(t, m, f.SessionID(), ChildExited)

		for _, s := range m.Sessions() {
			if s.SessionID == f.SessionID() {
				assert.Zero(t, s.Parked)
			}
		}
		assert.Empty(t, submittedLines(f))
	})

	t.Run("tool_wait_holds_the_flush", func(t *testing.T) {
		t.Parallel()
		m, f := newParkFleet(t, 50*time.Millisecond)
		// a tool call awaiting its result is work, however long the wait takes:
		// with no turn and no dialog to vouch for it, the tool events are all
		// the facts the gate gets
		f.Broadcast(ctl.EventToolStart, ctl.ToolStartData{ID: "c1", Name: "bash"})
		require.Eventually(t, func() bool {
			for _, s := range m.Sessions() {
				if s.SessionID == f.SessionID() {
					return s.OpenToolCalls == 1
				}
			}
			return false
		}, 2*time.Second, testPoll)
		require.NoError(t, m.QueueSubmit(t.Context(), f.SessionID(), ctl.SubmitParams{Line: "later"}))

		require.Never(t, func() bool { return len(submittedLines(f)) > 0 },
			150*time.Millisecond, testPoll)

		// the result lands, the wait ends, one fresh window flushes the line
		f.Broadcast(ctl.EventToolResult, ctl.ToolResultData{ID: "c1", Name: "bash"})
		require.Eventually(t, func() bool {
			return len(submittedLines(f)) == 1
		}, 2*time.Second, testPoll)
	})

	t.Run("other_provider_busy_does_not_hold", func(t *testing.T) {
		t.Parallel()
		m, home, f := newProviderFleet(t, 50*time.Millisecond,
			"01PARKANTHROPIC00000", "tokenA", "anthropic/claude-test")
		g := bindProviderStub(t, m, home, "01PARKOPENAI0000000", "tokenB", "openai/gpt-test")

		// openai works forever while anthropic sits quiet: the parked line may not
		// wait out another provider's turn
		g.Broadcast(ctl.EventTurnStart, nil)
		waitForRunning(t, m, g, true)
		require.NoError(t, m.QueueSubmit(t.Context(), f.SessionID(), ctl.SubmitParams{Line: "unblocked"}))
		require.Eventually(t, func() bool { return len(submittedLines(f)) == 1 },
			2*time.Second, testPoll)
	})

	t.Run("same_provider_busy_still_holds", func(t *testing.T) {
		t.Parallel()
		m, home, f := newProviderFleet(t, 50*time.Millisecond,
			"01PARKANTHROPIC00000", "tokenA", "anthropic/claude-test")
		g := bindProviderStub(t, m, home, "01PARKANTHROPICB0000", "tokenC", "anthropic/claude-b")

		// a peer on the same provider holds the gate until its turn ends
		g.Broadcast(ctl.EventTurnStart, nil)
		waitForRunning(t, m, g, true)
		require.NoError(t, m.QueueSubmit(t.Context(), f.SessionID(), ctl.SubmitParams{Line: "held"}))
		require.Never(t, func() bool { return len(submittedLines(f)) > 0 },
			150*time.Millisecond, testPoll)

		g.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		require.Eventually(t, func() bool { return len(submittedLines(f)) == 1 },
			2*time.Second, testPoll)
	})

	t.Run("unknown_session_refused", func(t *testing.T) {
		t.Parallel()
		m, _ := newParkFleet(t, time.Hour)
		require.ErrorIs(t, m.QueueSubmit(t.Context(), "01NOBODY00000000", ctl.SubmitParams{Line: "hi"}), ErrUnknownSession)
		_, _, err := m.QueueRecall(t.Context(), "01NOBODY00000000", "")
		require.ErrorIs(t, err, ErrUnknownSession)
	})

	t.Run("chained_child_flushes_last", func(t *testing.T) {
		t.Parallel()
		m, parent, child := newChainParkFleet(t)
		parent.Broadcast(ctl.EventTurnStart, nil) // hold the chain behind a live turn
		waitForRunning(t, m, parent, true)

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "chained line"})
		require.NoError(t, err)
		require.NoError(t, m.QueueSubmit(t.Context(), child.SessionID(),
			ctl.SubmitParams{Line: "queued prompt", PendingID: "qp1"}))
		require.Eventually(t, func() bool {
			for _, s := range m.Sessions() {
				if s.SessionID == child.SessionID() {
					return s.Parked == 1
				}
			}
			return false
		}, time.Second, testPoll)

		// the child's provider sits quiet, yet a live inbound chain holds the
		// flush past one window: the handoff line lands first
		require.Never(t, func() bool { return len(submittedLines(child)) > 0 },
			3*chainWindow, chainTickEvery)
		assert.Equal(t, ChainWaiting, chainStateOf(t, m, ch.ID))

		// the delivery does not hold on the child's parked prompt: it lands
		// while the queue still waits, and the queued line flushes behind it
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		waitChainState(t, m, ch.ID, ChainDone)
		require.Len(t, childSubmits(child), 1)
		assert.Equal(t, "chained line", childSubmits(child)[0])

		require.Eventually(t, func() bool { return len(submittedLines(child)) == 2 },
			2*time.Second, testPoll)
		assert.Equal(t, []string{"chained line", "queued prompt"}, submittedLines(child))
	})

	t.Run("cancel_releases_a_held_queue", func(t *testing.T) {
		t.Parallel()
		m, parent, child := newChainParkFleet(t)
		// the stub answers the final prompt but withholds its turn end, so the
		// chain parks in final while the child sits quiet on another provider
		parent.OnSubmit(func(p ctl.SubmitParams) {
			parent.Broadcast(ctl.EventTurnStart, nil)
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01PF1", Type: string(session.TypeMessage), TS: 101,
				Data: mustJSON(session.MessageData{
					Message: llm.Text(llm.RoleUser, p.Line), QueueIDs: []string{p.PendingID}}),
			}})
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01PA1", ParentID: "01PF1", Type: string(session.TypeMessage), TS: 102,
				Data: mustJSON(session.MessageData{
					Message: llm.Text(llm.RoleAssistant, "final answer")}),
			}})
		})

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainFinal)

		require.NoError(t, m.QueueSubmit(t.Context(), child.SessionID(),
			ctl.SubmitParams{Line: "queued prompt"}))

		// only the live inbound chain holds this flush: the final turn runs on
		// another provider and the child itself sits idle
		require.Never(t, func() bool { return len(submittedLines(child)) > 0 },
			3*chainWindow, chainTickEvery)

		require.NoError(t, m.CancelChain(t.Context(), ch.ID))
		assert.Equal(t, ChainCanceled, chainStateOf(t, m, ch.ID))

		// a terminal link releases the queue at its next quiet point
		require.Eventually(t, func() bool { return len(submittedLines(child)) == 1 },
			2*time.Second, testPoll)
		assert.Equal(t, "queued prompt", submittedLines(child)[0])
	})
}

// newTwinParkFleet starts a manager over a park store seeded with one stored
// row, ready for twin stubs of the session to attach against.
func newTwinParkFleet(t *testing.T, window time.Duration) (*Manager, string, *memStore, string) {
	t.Helper()
	home := testutil.IsolateDir(t)
	store := newMemStore()
	const sid = "01PARKTWIN000000000"
	_, err := store.SavePark(t.Context(), ParkedPrompt{
		SessionID: sid, Line: "later", PendingID: "p1", QueuedAt: time.Now(),
	})
	require.NoError(t, err)
	m := New(Options{
		Log:            testLogger(),
		Discover:       discoverAt(home),
		SavedSessions:  savedAt(home),
		PollInterval:   testPoll,
		BackoffBase:    testBackoff,
		BackoffMax:     testBackoffHi,
		ParkIdleWindow: window,
		Store:          store,
	})
	m.Start(t.Context())
	t.Cleanup(m.Stop)
	return m, home, store, sid
}

// bindTwinStub adds one serving twin of a session, distinct token, pid and
// transcript, and waits for its actor to attach.
func bindTwinStub(t *testing.T, m *Manager, home, sessionID, token string, pid int) *fleettest.Stub {
	t.Helper()
	f := fleettest.New(t, home, fleettest.Options{
		SessionID: sessionID, Token: token, PID: pid, Transcript: "twin-park-" + token + ".jsonl",
	})
	f.SetSnapshot(ctl.State{
		Session: ctl.Session{ID: sessionID},
		Model:   ctl.ModelState{Key: "anthropic/claude-test"},
	})
	f.WriteRegistry(t, os.Getpid(), time.Now())
	// the listing cannot tell the twins apart, the wait scans by token
	require.Eventually(t, func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		for key, a := range m.actors {
			if key.sessionID == sessionID && key.token == token {
				return a.status.Load().State == ChildOnline
			}
		}
		return false
	}, 2*time.Second, testPoll)
	return f
}

// parkedCount reports the parked count on the twin row serving pid, -1 when
// the listing has no such row yet.
func parkedCount(m *Manager, sessionID string, pid int) int {
	for _, st := range m.Sessions() {
		if st.SessionID == sessionID && st.PID == pid {
			return st.Parked
		}
	}
	return -1
}

// twinKey returns the actor key serving one token of a session.
func twinKey(t *testing.T, m *Manager, sessionID, token string) actorKey {
	t.Helper()
	m.mu.Lock()
	defer m.mu.Unlock()
	for key := range m.actors {
		if key.sessionID == sessionID && key.token == token {
			return key
		}
	}
	t.Fatal("no actor serves the token")
	return actorKey{}
}

func TestRestoreParks(t *testing.T) {
	t.Parallel()

	t.Run("rebind_during_backoff", func(t *testing.T) {
		t.Parallel()
		a, _, store := newBackoffActor(t, "later")
		require.Nil(t, a.view) // never dialed: the reconnect backoff holds the actor

		// a rebind's parks land while the actor still waits to connect, the
		// recreate race the CI run hit, prepare arms the flush at connect
		a.handle(msgRestoreParks{})
		require.Len(t, a.parked, 1)
		assert.Equal(t, "later", a.parked[0].params.Line)
		assert.Nil(t, a.parkTimer) // nothing flushes while disconnected
		assert.True(t, a.busyFloor.IsZero())
		assert.Len(t, store.allParks(), 1) // the row stays until the line lands
	})

	t.Run("flush_after_reconnect", func(t *testing.T) {
		t.Parallel()
		a, f, store := newBackoffActor(t, "later")
		a.handle(msgRestoreParks{}) // parks land during the backoff wait
		require.Len(t, a.parked, 1)

		// the dial lands: prepare raises the floor and re-arms the flush
		require.True(t, a.tryConnect())
		require.True(t, a.ready())
		assert.False(t, a.busyFloor.IsZero())

		// the test goroutine stands in as the actor, draining until the flush
		require.Eventually(t, func() bool {
			select {
			case msg := <-a.mailbox:
				a.handle(msg)
			default:
			}
			return len(submittedLines(f)) == 1
		}, 2*time.Second, testPoll)
		assert.Equal(t, []string{"later"}, submittedLines(f))
		assert.Empty(t, store.allParks()) // the delivered row never resubmits
	})
}

func TestRestoreParksTwins(t *testing.T) {
	t.Parallel()

	t.Run("queue_follows_lower_pid_twin", func(t *testing.T) {
		t.Parallel()
		m, home, store, sid := newTwinParkFleet(t, 250*time.Millisecond)
		older := bindTwinStub(t, m, home, sid, "tok-park-old", 6102)
		older.Broadcast(ctl.EventTurnStart, nil) // hold the flush behind a live turn
		waitForRunning(t, m, older, true)
		newer := bindTwinStub(t, m, home, sid, "tok-park-new", 6101)

		// the first prepare drained the stored rows, the second twin's prepare
		// moves the queue onto the twin commands route to
		require.Eventually(t, func() bool {
			return parkedCount(m, sid, 6102) == 0 && parkedCount(m, sid, 6101) == 1
		}, 2*time.Second, testPoll)
		assert.Equal(t, twinKey(t, m, sid, "tok-park-new"), m.route(sid).key)

		// snapshots read the same queue the commands do
		st, err := m.Snapshot(t.Context(), sid)
		require.NoError(t, err)
		assert.Equal(t, []ctl.QueueRow{{ID: "p1", Text: "later"}}, st.ParkedRows)

		// the queue flushes through the winning twin's own connection
		older.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		require.Eventually(t, func() bool {
			return len(submittedLines(newer)) == 1
		}, 2*time.Second, testPoll)
		assert.Equal(t, []string{"later"}, submittedLines(newer))
		assert.Empty(t, submittedLines(older))
		// the row drains on the actor after the stub saw the line, it never resubmits
		require.Eventually(t, func() bool { return len(store.allParks()) == 0 },
			2*time.Second, testPoll)
	})

	t.Run("queue_stays_with_lower_pid", func(t *testing.T) {
		t.Parallel()
		m, home, _, sid := newTwinParkFleet(t, time.Hour)
		bindTwinStub(t, m, home, sid, "tok-park-a", 6101)
		bindTwinStub(t, m, home, sid, "tok-park-b", 6102)

		// the second twin's prepare leaves the queue with the twin commands
		// route to, whichever order the prepares ran in
		require.Eventually(t, func() bool {
			return parkedCount(m, sid, 6101) == 1 && parkedCount(m, sid, 6102) == 0
		}, 2*time.Second, testPoll)
		assert.Equal(t, twinKey(t, m, sid, "tok-park-a"), m.route(sid).key)

		params, ok, err := m.QueueRecall(t.Context(), sid, "")
		require.NoError(t, err)
		assert.True(t, ok)
		assert.Equal(t, "later", params.Line)
	})

	t.Run("stopped_twin_hands_queue_over", func(t *testing.T) {
		t.Parallel()
		m, home, store, sid := newTwinParkFleet(t, time.Hour)
		holder := bindTwinStub(t, m, home, sid, "tok-park-a", 6101)
		bindTwinStub(t, m, home, sid, "tok-park-b", 6102)
		require.Eventually(t, func() bool {
			return parkedCount(m, sid, 6101) == 1 && parkedCount(m, sid, 6102) == 0
		}, 2*time.Second, testPoll)

		// the record leaves discovery: the stopping actor's queue rejoins the
		// surviving twin instead of dying with it
		holder.RemoveRegistry()
		require.Eventually(t, func() bool {
			return parkedCount(m, sid, 6102) == 1
		}, 2*time.Second, testPoll)
		assert.Len(t, store.allParks(), 1) // the row stays until the line lands

		params, ok, err := m.QueueRecall(t.Context(), sid, "")
		require.NoError(t, err)
		assert.True(t, ok)
		assert.Equal(t, "later", params.Line)
	})
}
