package fleet

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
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

// chainWindow and chainTickEvery tune chain fleets for tests.
const (
	chainWindow    = 50 * time.Millisecond
	chainTickEvery = 20 * time.Millisecond
)

// newChainFleet starts a fast manager plus one serving stub named parent,
// whose transcript is written before the fleet attaches so the backfill
// carries it.
func newChainFleet(t *testing.T, transcript ...session.Entry) (*Manager, *fleettest.Stub, string) {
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
	f := fleettest.New(t, home, fleettest.Options{SessionID: "01PARENTSESSION00000A"})
	f.SetSnapshot(ctl.State{Session: ctl.Session{ID: f.SessionID()}})
	if len(transcript) > 0 {
		f.WriteTranscript(t, transcript...)
	}
	f.WriteRegistry(t, os.Getpid(), time.Now())
	waitForState(t, m, f.SessionID(), ChildOnline)
	// every parent stub enters with a completed prior turn, so a bare chain
	// starts from a real review point rather than an unexplained idle row
	f.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
	return m, f, home
}

// chainStub binds a second serving stub beside an existing fleet, sharing
// the fleet's isolated home. The transcript writes before the registry does,
// so the fleet's attach backfill carries it.
func chainStub(t *testing.T, m *Manager, home, sessionID string, transcript ...session.Entry) *fleettest.Stub {
	t.Helper()
	f := fleettest.New(t, home, fleettest.Options{SessionID: sessionID})
	f.SetSnapshot(ctl.State{Session: ctl.Session{ID: f.SessionID()}})
	if len(transcript) > 0 {
		f.WriteTranscript(t, transcript...)
	}
	f.WriteRegistry(t, os.Getpid(), time.Now())
	waitForState(t, m, f.SessionID(), ChildOnline)
	return f
}

// assistantEntry builds one assistant message entry for transcripts.
func assistantEntry(t *testing.T, id, parent, text string) session.Entry {
	t.Helper()
	return mustEntry(t, id, parent, session.TypeMessage,
		session.MessageData{Message: llm.Text(llm.RoleAssistant, text)})
}

// failedEntry builds one assistant message entry whose turn stopped with an
// error, the trace a failed turn leaves in a recording.
func failedEntry(t *testing.T, id, parent, text string) session.Entry {
	t.Helper()
	return mustEntry(t, id, parent, session.TypeMessage,
		session.MessageData{Message: llm.Text(llm.RoleAssistant, text), Stop: llm.StopError})
}

// chainStateOf reads one chain's state from the registry snapshot.
func chainStateOf(t *testing.T, m *Manager, id string) string {
	t.Helper()
	for _, ch := range m.ChainList() {
		if ch.ID == id {
			return ch.State
		}
	}
	return ""
}

// waitChainState blocks until one chain reaches the wanted state. The window
// rides high: the suite runs starved under -cpu=1 stress.
func waitChainState(t *testing.T, m *Manager, id, state string) Chain {
	t.Helper()
	require.Eventually(t, func() bool { return chainStateOf(t, m, id) == state },
		10*time.Second, testPoll)
	for _, ch := range m.ChainList() {
		if ch.ID == id {
			return ch
		}
	}
	return Chain{}
}

// childSubmits reads every line the child stub received through submit.
func childSubmits(f *fleettest.Stub) []string {
	var lines []string
	for _, req := range f.Received() {
		if req.Method != ctl.MethodSubmit {
			continue
		}
		var p ctl.SubmitParams
		if json.Unmarshal(req.Params, &p) == nil && p.Line != "" {
			lines = append(lines, p.Line)
		}
	}
	return lines
}

func TestChainLine(t *testing.T) {
	t.Parallel()
	t.Run("wraps_tail_and_prompt", func(t *testing.T) {
		t.Parallel()
		line := chainLine(strings.Repeat("x", 9000), "continue")
		require.True(t, strings.HasPrefix(line, chainLineHeader+"\n"))
		require.True(t, strings.HasSuffix(line, chainLineSep+"continue"))
		// the tail keeps its end: 8000 of the original runes survive
		body := line[len(chainLineHeader)+1 : strings.Index(line, chainLineSep)]
		assert.Len(t, []rune(body), maxComposedRunes)
		assert.True(t, strings.HasSuffix(body, "x"))
	})
}

func TestChainHeld(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name string
		st   Status
		want bool
	}{
		{name: "idle"},
		{name: "dialog", st: Status{digestFacts: digestFacts{OpenInteractions: 1}}, want: true},
		{name: "running", st: Status{digestFacts: digestFacts{Running: true}}, want: true},
		{name: "spinning", st: Status{digestFacts: digestFacts{Spinning: true}}, want: true},
		{name: "tool wait", st: Status{digestFacts: digestFacts{OpenToolCalls: 1}}, want: true},
		{name: "queued", st: Status{Queued: 1}, want: true},
		{name: "parked", st: Status{digestFacts: digestFacts{Parked: 1}}, want: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			assert.Equal(t, tc.want, chainHeld(&tc.st))
		})
	}
}

// TestTurnFailed pins the stop facts a chain reads as a failed turn: the
// digest's own failure vocabulary, every other end is a review point.
func TestTurnFailed(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name   string
		stop   string
		stopEr string
		want   bool
	}{
		{name: "idle"},
		{name: "end_turn", stop: "end_turn"},
		{name: "aborted", stop: "aborted"},
		{name: "max_tokens", stop: "max_tokens"},
		{name: "stop_error", stop: "error", want: true},
		{name: "transport_error", stopEr: "provider 500", want: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			st := Status{digestFacts: digestFacts{LastStop: tc.stop, LastStopErr: tc.stopEr}}
			assert.Equal(t, tc.want, turnFailed(&st))
		})
	}
}

// TestChainInReview pins the review-point rule: a clean turn end at or after
// the stamp releases, a failed one never does, work in flight never does.
func TestChainInReview(t *testing.T) {
	t.Parallel()

	ended := func(facts digestFacts) *Status { return &Status{digestFacts: facts} }
	clean := digestFacts{LastTurnEnd: 20, LastStop: "end_turn"}
	assert.True(t, chainInReview(ended(clean), 0))
	assert.True(t, chainInReview(ended(clean), 20))
	assert.False(t, chainInReview(ended(clean), 21)) // the turn predates the stamp
	// no turn ever ended
	assert.False(t, chainInReview(ended(digestFacts{LastStop: "end_turn"}), 0))

	assert.False(t, chainInReview(ended(digestFacts{LastTurnEnd: 20, LastStopErr: "provider 500"}), 0))
	assert.False(t, chainInReview(ended(digestFacts{LastTurnEnd: 20, LastStop: "error"}), 0))
	busy := clean
	busy.Running = true
	assert.False(t, chainInReview(ended(busy), 0))
}

func TestChainDeliveryHeld(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name string
		st   Status
		want bool
	}{
		{name: "idle"},
		{name: "dialog", st: Status{digestFacts: digestFacts{OpenInteractions: 1}}, want: true},
		{name: "running", st: Status{digestFacts: digestFacts{Running: true}}, want: true},
		{name: "spinning", st: Status{digestFacts: digestFacts{Spinning: true}}, want: true},
		{name: "tool wait", st: Status{digestFacts: digestFacts{OpenToolCalls: 1}}, want: true},
		// the delivering side ignores the child's own queue: parks defer to the
		// chained line and wire rows already sit ahead of it
		{name: "queued", st: Status{Queued: 1}},
		{name: "parked", st: Status{digestFacts: digestFacts{Parked: 1}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			assert.Equal(t, tc.want, chainDeliveryHeld(&tc.st))
		})
	}
}

// chainStubWorkspace binds a serving stub whose live row carries a real
// workspace, so chain command tests can run against a directory that exists.
// The registry record names no workspace, so the sighting's own workspace
// grouping stays silent: the group tests drive inheritWorkspaceGroup by hand.
func chainStubWorkspace(t *testing.T, m *Manager, home, sessionID, workspace string) *fleettest.Stub {
	t.Helper()
	f := fleettest.New(t, home, fleettest.Options{SessionID: sessionID})
	f.SetSnapshot(ctl.State{
		Session: ctl.Session{ID: sessionID}, Workspace: workspace, Cwd: workspace,
	})
	f.WriteRegistryWithoutWorkspace(t, os.Getpid(), time.Now())
	waitForState(t, m, f.SessionID(), ChildOnline)
	return f
}

// TestPreRunBlock covers the pre-run block mechanics: the jobs' wording, the
// outcome names, the bounded output head, and the bounded sh -c run itself.
func TestPreRunBlock(t *testing.T) {
	t.Parallel()
	t.Run("block_wording_mirrors_jobs", func(t *testing.T) {
		t.Parallel()
		line := PreRunBlock("echo hi", "succeeded", "hi\n", "continue", chainCommandOutputMax)
		assert.Equal(t,
			"Pre-run command `echo hi` succeeded; its output:\n\nhi\n\n---\n\ncontinue", line)
	})

	t.Run("outcome_names_each_ending", func(t *testing.T) {
		t.Parallel()
		assert.Equal(t, "succeeded", CommandOutcome(0, nil))
		assert.Equal(t, "failed with exit 3", CommandOutcome(3, nil))
		assert.Equal(t, "did not finish", CommandOutcome(-1, context.DeadlineExceeded))
	})

	t.Run("caps_output_head", func(t *testing.T) {
		t.Parallel()
		line := PreRunBlock("gate", "succeeded", strings.Repeat("x", 300), "the prompt", 100)
		assert.Contains(t, line, strings.Repeat("x", 100))
		assert.NotContains(t, line, strings.Repeat("x", 101))
		assert.True(t, strings.HasSuffix(line, "the prompt"))
	})

	t.Run("command_runs_in_the_given_dir", func(t *testing.T) {
		t.Parallel()
		dir := t.TempDir()
		require.NoError(t, os.WriteFile(filepath.Join(dir, "marker.txt"), []byte("spot me"), 0o600))
		out, code, err := runChainCommand(t.Context(), dir, "cat marker.txt")
		require.NoError(t, err)
		assert.Equal(t, 0, code)
		assert.Equal(t, "spot me", strings.TrimRight(out, "\n"))
	})

	t.Run("failed_command_reports_its_code", func(t *testing.T) {
		t.Parallel()
		out, code, err := runChainCommand(t.Context(), "", "echo boom >&2; exit 4")
		require.Error(t, err)
		assert.Equal(t, 4, code)
		assert.Contains(t, out, "boom")
	})

	t.Run("missing_dir_reports_a_negative_code", func(t *testing.T) {
		t.Parallel()
		_, code, err := runChainCommand(t.Context(), filepath.Join(t.TempDir(), "gone"), "echo hi")
		require.Error(t, err)
		assert.Equal(t, -1, code)
	})

	t.Run("caps_huge_output", func(t *testing.T) {
		// a stream far past the cap: capture stops at the bound while the
		// command still runs to its own exit
		want := strings.Repeat("0123456789\n", 2000)[:chainCaptureMax]
		out, code, err := runChainCommand(t.Context(), "", "yes 0123456789 | head -c 1000000")
		require.NoError(t, err)
		assert.Zero(t, code)
		assert.Equal(t, want, out)
	})
}

func TestChainCollectResponseRequiresMark(t *testing.T) {
	t.Parallel()
	m, parent, _ := newChainFleet(t,
		prompt(t, "01U1", "", "first question"),
		assistantEntry(t, "01A1", "01U1", "old answer"))

	// an absent mark never owns the newest answer, whatever the transcript
	// holds above the retained window
	_, ok := m.collectResponse(t.Context(), parent.SessionID(), "01MISSING")
	assert.False(t, ok)
}

func TestCreateChain(t *testing.T) {
	t.Parallel()
	t.Run("refuses_unknown_and_same_sessions", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		_, err := m.CreateChain(t.Context(), parent.SessionID(), "01MISSING000000000",
			ChainParams{ChildPrompt: "go"})
		require.ErrorIs(t, err, ErrUnknownSession)

		_, err = m.CreateChain(t.Context(), parent.SessionID(), parent.SessionID(),
			ChainParams{ChildPrompt: "go"})
		require.ErrorIs(t, err, ErrChainInvalid)

		_, err = m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{})
		require.ErrorIs(t, err, ErrChainInvalid)
	})

	t.Run("refuses_conflict_and_cycle", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		parent.Broadcast(ctl.EventTurnStart, nil) // hold every chain in waiting
		waitForRunning(t, m, parent, true)
		mid := chainStub(t, m, home, "01CHILDSESSION00000B")
		other := chainStub(t, m, home, "01THIRDSESSION000000C")

		first, err := m.CreateChain(t.Context(), parent.SessionID(), mid.SessionID(),
			ChainParams{ChildPrompt: "go"})
		require.NoError(t, err)

		_, err = m.CreateChain(t.Context(), other.SessionID(), mid.SessionID(),
			ChainParams{ChildPrompt: "again"})
		require.ErrorIs(t, err, ErrChainConflict)

		_, err = m.CreateChain(t.Context(), mid.SessionID(), parent.SessionID(),
			ChainParams{ChildPrompt: "loop"})
		require.ErrorIs(t, err, ErrChainCycle)

		require.NoError(t, m.CancelChain(t.Context(), first.ID))
		// a canceled chain frees the child for a fresh link
		_, err = m.CreateChain(t.Context(), other.SessionID(), mid.SessionID(),
			ChainParams{ChildPrompt: "again"})
		assert.NoError(t, err)
	})

	t.Run("enforces_the_cap", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		parent.Broadcast(ctl.EventTurnStart, nil)
		waitForRunning(t, m, parent, true)
		m.mu.Lock()
		for i := range maxChains {
			m.chains[strings.Repeat("0", 7)+string(rune('a'+i))] = &chainRun{ch: Chain{
				ID:       strings.Repeat("0", 7) + string(rune('a'+i)),
				ParentID: parent.SessionID(),
				ChildID:  strings.Repeat("1", 8),
				State:    ChainWaiting,
			}}
		}
		m.mu.Unlock()

		child := chainStub(t, m, home, "01CHILDSESSION00000B")
		_, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "go"})
		assert.ErrorIs(t, err, ErrTooManyChains)
	})

	t.Run("stamps_never_collide", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		parent.Broadcast(ctl.EventTurnStart, nil) // hold every chain in waiting
		waitForRunning(t, m, parent, true)
		mid := chainStub(t, m, home, "01CHILDSESSION00000B")
		other := chainStub(t, m, home, "01THIRDSESSION000000C")

		// back-to-back creates land inside one millisecond, yet the stored
		// created_at still orders them the way they were created
		first, err := m.CreateChain(t.Context(), parent.SessionID(), mid.SessionID(),
			ChainParams{ChildPrompt: "go"})
		require.NoError(t, err)
		second, err := m.CreateChain(t.Context(), parent.SessionID(), other.SessionID(),
			ChainParams{ChildPrompt: "go"})
		require.NoError(t, err)
		assert.Less(t, first.CreatedAt, second.CreatedAt)

		// the store reads them back in that same order
		rows, err := m.store.LoadChains(t.Context())
		require.NoError(t, err)
		require.Len(t, rows, 2)
		assert.Equal(t, []string{first.ID, second.ID}, []string{rows[0].ID, rows[1].ID})
	})
}

func TestNextChainStampLocked(t *testing.T) {
	t.Parallel()
	m := New(Options{Log: testLogger(), Store: newMemStore(), Discover: noLive, SavedSessions: noSaved})

	m.mu.Lock()
	first := m.nextChainStampLocked()
	assert.GreaterOrEqual(t, first, time.Now().Add(-time.Second).UnixMilli())
	// a registered chain stamped ahead, by a clock that stepped back: the
	// next stamp lands past it, never beside it
	m.chains["chn_ahead"] = &chainRun{ch: Chain{ID: "chn_ahead", CreatedAt: first + 5}}
	assert.Equal(t, first+6, m.nextChainStampLocked())
	m.mu.Unlock()
}

// TestChainQueuedChildNaming covers the create-time labeler kick: a queued
// child names from its start prompt at once, a stored title stands instead.
func TestChainQueuedChildNaming(t *testing.T) {
	t.Parallel()
	t.Run("names_from_start_prompt", func(t *testing.T) {
		store := newMemStore()
		bin, runs := fakeNamerBin(t)
		home := testutil.IsolateDir(t)
		m := New(Options{
			Log:            testLogger(),
			Discover:       discoverAt(home),
			SavedSessions:  savedAt(home),
			PollInterval:   testPoll,
			BackoffBase:    testBackoff,
			BackoffMax:     testBackoffHi,
			AjentBin:       bin,
			Store:          store,
			ParkIdleWindow: chainWindow,
			ChainPoll:      chainTickEvery,
		})
		m.Start(t.Context())
		t.Cleanup(m.Stop)

		parent := fleettest.New(t, home, fleettest.Options{SessionID: "01PARENTSESSION00000A"})
		parent.SetSnapshot(ctl.State{Session: ctl.Session{ID: parent.SessionID()}})
		parent.WriteRegistry(t, os.Getpid(), time.Now())
		waitForState(t, m, parent.SessionID(), ChildOnline)
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		_, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "fix the login flow"})
		require.NoError(t, err)

		// the labeler queries the start prompt at create, not at handoff
		require.Eventually(t, func() bool {
			return store.titlesSnapshot()[child.SessionID()] == "Fix login flow"
		}, 2*time.Second, testPoll)
		assert.Equal(t, 1, runs())
	})

	t.Run("stored_title_skips_namer", func(t *testing.T) {
		store := newMemStore()
		bin, runs := fakeNamerBin(t)
		home := testutil.IsolateDir(t)
		m := New(Options{
			Log:            testLogger(),
			Discover:       discoverAt(home),
			SavedSessions:  savedAt(home),
			PollInterval:   testPoll,
			BackoffBase:    testBackoff,
			BackoffMax:     testBackoffHi,
			AjentBin:       bin,
			Store:          store,
			ParkIdleWindow: chainWindow,
			ChainPoll:      chainTickEvery,
		})
		m.Start(t.Context())
		t.Cleanup(m.Stop)

		parent := fleettest.New(t, home, fleettest.Options{SessionID: "01PARENTSESSION00000A"})
		parent.SetSnapshot(ctl.State{Session: ctl.Session{ID: parent.SessionID()}})
		parent.WriteRegistry(t, os.Getpid(), time.Now())
		waitForState(t, m, parent.SessionID(), ChildOnline)
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		child := chainStub(t, m, home, "01CHILDSESSION00000B")
		require.NoError(t, m.SetTitle(t.Context(), child.SessionID(), "hand picked"))

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "fix the login flow"})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainDone)

		// the typed name stands, the labeler never runs for the child
		assert.Equal(t, 0, runs())
		assert.Equal(t, "hand picked", store.titlesSnapshot()[child.SessionID()])
	})

	t.Run("queued_child_waits_out_submit", func(t *testing.T) {
		store := newMemStore()
		bin, prompts := promptRecordingNamerBin(t)
		home := testutil.IsolateDir(t)
		m := New(Options{
			Log:            testLogger(),
			Discover:       discoverAt(home),
			SavedSessions:  savedAt(home),
			PollInterval:   testPoll,
			BackoffBase:    testBackoff,
			BackoffMax:     testBackoffHi,
			AjentBin:       bin,
			Store:          store,
			ParkIdleWindow: chainWindow,
			ChainPoll:      chainTickEvery,
		})
		m.Start(t.Context())
		t.Cleanup(m.Stop)

		parent := fleettest.New(t, home, fleettest.Options{SessionID: "01PARENTSESSION00000A"})
		parent.SetSnapshot(ctl.State{Session: ctl.Session{ID: parent.SessionID()}})
		parent.WriteRegistry(t, os.Getpid(), time.Now())
		waitForState(t, m, parent.SessionID(), ChildOnline)
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		// the child is mid first turn: its prompt landed upstream, the entry has
		// not committed yet
		require.NoError(t, m.Submit(t.Context(), child.SessionID(),
			ctl.SubmitParams{Line: "child's own first ask", PendingID: "s1"}))

		_, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "chained line"})
		require.NoError(t, err)

		// the queued start prompt must not claim the title over the submit
		require.Never(t, func() bool { return prompts() != "" },
			120*time.Millisecond, testPoll)

		// the child's committed entry names the session from the real prompt
		child.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: wireEntry(fleettest.Entry{
			ID:   "01CHILDFIRSTMSG0001",
			Type: session.TypeMessage,
			Data: mustJSON(session.MessageData{
				Message: llm.Text(llm.RoleUser, "child's own first ask"),
			}),
		})})

		require.Eventually(t, func() bool {
			return store.titlesSnapshot()[child.SessionID()] == "Fix login flow"
		}, 2*time.Second, testPoll)
		assert.Contains(t, prompts(), "child's own first ask")
		assert.NotContains(t, prompts(), "chained line")
	})
}

func TestChainPump(t *testing.T) {
	t.Parallel()
	t.Run("bare_prompt_without_final", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue from here", PendingID: "pd1"})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainDone)

		// no final prompt: the child gets its prompt alone, the parent's latest
		// response never rides along
		lines := childSubmits(child)
		require.Len(t, lines, 1)
		assert.Equal(t, "continue from here", lines[0])
	})

	t.Run("final_prompt_hands_off_its_response", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "old answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		// the stub answers the final prompt like a served turn would: the
		// submitted line commits under its pending id, a fresh response follows,
		// the turn ends
		parent.OnSubmit(func(p ctl.SubmitParams) {
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01U2", ParentID: "01A1", Type: string(session.TypeMessage),
				TS: 101, Data: mustJSON(session.MessageData{
					Message:  llm.Text(llm.RoleUser, p.Line),
					QueueIDs: []string{p.PendingID}}),
			}})
			parent.Broadcast(ctl.EventTurnStart, nil)
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01A2", ParentID: "01U2", Type: string(session.TypeMessage),
				TS: 102, Data: mustJSON(session.MessageData{
					Message: llm.Text(llm.RoleAssistant, "fresh answer")}),
			}})
			parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		})

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainDone)

		// the final prompt ran on the parent, the fresh response rode the line
		var finalSeen bool
		for _, req := range parent.Received() {
			if req.Method == ctl.MethodSubmit {
				finalSeen = true
			}
		}
		assert.True(t, finalSeen)
		lines := childSubmits(child)
		require.Len(t, lines, 1)
		assert.Contains(t, lines[0], "fresh answer")
		assert.NotContains(t, lines[0], "old answer")
	})

	t.Run("waits_out_the_parent_turn", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		parent.Broadcast(ctl.EventTurnStart, nil)
		waitForRunning(t, m, parent, true)
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)
		require.Never(t, func() bool { return len(childSubmits(child)) > 0 },
			3*chainWindow, chainTickEvery)
		assert.Equal(t, ChainWaiting, chainStateOf(t, m, ch.ID))

		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		waitChainState(t, m, ch.ID, ChainDone)
		require.Len(t, childSubmits(child), 1)
	})

	t.Run("sequence_waits_for_the_inbound_handoff", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		// the mid session answers its handoff like a served turn would, so the
		// second link has a fresh response to collect once it may run
		mid := chainStub(t, m, home, "01CHILDSESSION00000B")
		mid.OnSubmit(func(p ctl.SubmitParams) {
			mid.Broadcast(ctl.EventTurnStart, nil)
			mid.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01M2", Type: string(session.TypeMessage),
				TS: 201, Data: mustJSON(session.MessageData{
					Message: llm.Text(llm.RoleUser, p.Line)}),
			}})
			mid.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01M3", ParentID: "01M2", Type: string(session.TypeMessage),
				TS: 202, Data: mustJSON(session.MessageData{
					Message: llm.Text(llm.RoleAssistant, "mid answer")}),
			}})
			mid.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		})
		third := chainStub(t, m, home, "01THIRDSESSION000000C")

		parent.Broadcast(ctl.EventTurnStart, nil) // hold the first link in waiting
		waitForRunning(t, m, parent, true)

		first, err := m.CreateChain(t.Context(), parent.SessionID(), mid.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)
		second, err := m.CreateChain(t.Context(), mid.SessionID(), third.SessionID(),
			ChainParams{ChildPrompt: "pick it up"})
		require.NoError(t, err)

		// the mid session is idle and quiet, but the inbound link holds the
		// sequence: the second chain neither hands off nor fails early
		require.Never(t, func() bool { return chainStateOf(t, m, second.ID) != ChainWaiting },
			3*chainWindow, chainTickEvery)

		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		waitChainState(t, m, first.ID, ChainDone)
		waitChainState(t, m, second.ID, ChainDone)

		// both lines landed in order: the mid session received the parent's
		// chain, the third session the mid session's handoff, bare prompts
		// since neither link asked for a final prompt
		midLines := childSubmits(mid)
		require.Len(t, midLines, 1)
		assert.Equal(t, "continue", midLines[0])
		lines := childSubmits(third)
		require.Len(t, lines, 1)
		assert.Equal(t, "pick it up", lines[0])
	})

	t.Run("waits_out_queued_prompts", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		parent.Broadcast(ctl.EventTurnStart, nil)
		waitForRunning(t, m, parent, true)
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		// a second prompt sits queued behind the running turn, so the session
		// still owes work even between its turns
		parent.Broadcast(ctl.EventQueued, ctl.QueuedData{
			Rows: []ctl.QueueRow{{ID: "q1", Text: "next thing"}},
		})
		require.Eventually(t, func() bool {
			for _, s := range m.Sessions() {
				if s.SessionID == parent.SessionID() {
					return s.Queued == 1
				}
			}
			return false
		}, 2*time.Second, testPoll)

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)

		// the running turn ends but the queued prompt still owes its turn: the
		// chain must hold, firing here interleaves the handoff with owed work
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		waitForRunning(t, m, parent, false)
		require.Never(t, func() bool { return len(childSubmits(child)) > 0 },
			5*chainWindow, chainTickEvery)

		// the queue drains, the parent finally sits in review
		parent.Broadcast(ctl.EventQueued, ctl.QueuedData{})
		waitChainState(t, m, ch.ID, ChainDone)
		require.Len(t, childSubmits(child), 1)
	})

	t.Run("canceled_before_delivery_never_submits", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		parent.Broadcast(ctl.EventTurnStart, nil)
		waitForRunning(t, m, parent, true)
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)
		require.NoError(t, m.CancelChain(t.Context(), ch.ID))
		assert.Equal(t, ChainCanceled, chainStateOf(t, m, ch.ID))

		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		require.Never(t, func() bool { return len(childSubmits(child)) > 0 },
			5*chainWindow, chainTickEvery)
	})

	t.Run("fails_when_the_final_turn_made_no_text", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		// the final prompt lands and its turn ends without any assistant text
		parent.OnSubmit(func(p ctl.SubmitParams) {
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01U2", Type: string(session.TypeMessage),
				TS: 101, Data: mustJSON(session.MessageData{
					Message:  llm.Text(llm.RoleUser, p.Line),
					QueueIDs: []string{p.PendingID}}),
			}})
			parent.Broadcast(ctl.EventTurnStart, nil)
			parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		})

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
		require.NoError(t, err)
		failed := waitChainState(t, m, ch.ID, ChainFailed)
		assert.Equal(t, "nothing to hand off", failed.Reason)
		assert.Empty(t, childSubmits(child))
	})

	t.Run("child_exit_fails_the_chain", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		parent.Broadcast(ctl.EventTurnStart, nil)
		waitForRunning(t, m, parent, true)
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)
		child.Exit("done")
		waitForState(t, m, child.SessionID(), ChildExited)

		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		failed := waitChainState(t, m, ch.ID, ChainFailed)
		assert.Equal(t, "child exited", failed.Reason)
	})

	t.Run("update_reruns_waiting_and_refuses_late", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)
		edited, err := m.UpdateChain(t.Context(), ch.ID,
			ChainParams{ChildPrompt: "edited prompt"})
		require.NoError(t, err)
		assert.Equal(t, ChainWaiting, edited.State)

		waitChainState(t, m, ch.ID, ChainDone)
		lines := childSubmits(child)
		require.Len(t, lines, 1)
		assert.Equal(t, "edited prompt", lines[0])

		_, err = m.UpdateChain(t.Context(), ch.ID, ChainParams{ChildPrompt: "late"})
		assert.ErrorIs(t, err, ErrChainEditing)
	})

	t.Run("bare_prompt_waits_for_a_review_point", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		parent := chainPersistStub(t, home, "01PARENTSESSION00000A", "parent.jsonl")
		m := startChainFleetAt(t, chainFleetConfig{store: newMemStore()}, home)
		waitForState(t, m, parent.SessionID(), ChildOnline)
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)
		require.Never(t, func() bool { return chainStateOf(t, m, ch.ID) != ChainWaiting },
			3*chainWindow, chainTickEvery)
		assert.Empty(t, childSubmits(child))

		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		waitChainState(t, m, ch.ID, ChainDone)
		require.Len(t, childSubmits(child), 1)
	})

	t.Run("final_prompt_waits_for_its_own_review", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "old answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		release := make(chan struct{})
		parent.OnSubmit(func(p ctl.SubmitParams) {
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01U2", ParentID: "01A1", Type: string(session.TypeMessage),
				TS: 101, Data: mustJSON(session.MessageData{
					Message: llm.Text(llm.RoleUser, p.Line), QueueIDs: []string{p.PendingID}}),
			}})
			<-release
			parent.Broadcast(ctl.EventTurnStart, nil)
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01A2", ParentID: "01U2", Type: string(session.TypeMessage),
				TS: 102, Data: mustJSON(session.MessageData{
					Message: llm.Text(llm.RoleAssistant, "fresh answer")}),
			}})
			parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		})

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainFinal)

		// the mark landed, but the prior review predates the final submit: the
		// child holds until this turn reaches its own review point
		require.Never(t, func() bool { return len(childSubmits(child)) > 0 },
			3*chainWindow, chainTickEvery)
		close(release)
		waitChainState(t, m, ch.ID, ChainDone)
		require.Len(t, childSubmits(child), 1)
		assert.Contains(t, childSubmits(child)[0], "fresh answer")
	})
}

// waitForStop blocks until the listing row reports the session's last stop.
func waitForStop(t *testing.T, m *Manager, f *fleettest.Stub, stop string) {
	t.Helper()
	require.Eventually(t, func() bool {
		for _, s := range m.Sessions() {
			if s.SessionID == f.SessionID() {
				return s.LastStop == stop
			}
		}
		return false
	}, 2*time.Second, testPoll)
}

// humanTurn replays a human-driven turn on one stub: the prompt commits, the
// turn starts, its answer lands and the turn ends cleanly.
func humanTurn(f *fleettest.Stub, userID, parentID, text, answerID, answerText string) {
	f.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
		ID: userID, ParentID: parentID, Type: string(session.TypeMessage),
		TS: time.Now().UnixMilli(), Data: mustJSON(session.MessageData{
			Message: llm.Text(llm.RoleUser, text)}),
	}})
	f.Broadcast(ctl.EventTurnStart, nil)
	f.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
		ID: answerID, ParentID: userID, Type: string(session.TypeMessage),
		TS: time.Now().UnixMilli(), Data: mustJSON(session.MessageData{
			Message: llm.Text(llm.RoleAssistant, answerText)}),
	}})
	f.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
}

// TestChainFailedTurn pins the failure rule: a failed turn is no review point,
// the chain holds until the human drives the session through a turn that ends
// cleanly, then hands off that turn's answer. Nothing fails and nothing behind
// the held link advances on its own.
func TestChainFailedTurn(t *testing.T) {
	t.Parallel()
	t.Run("final_turn_failure_holds", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		// the final prompt lands, its stream fails before any text: ajent
		// records nothing for the failed call and ends the turn with the error
		parent.OnSubmit(func(p ctl.SubmitParams) {
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01U2", ParentID: "01A1", Type: string(session.TypeMessage),
				TS: 101, Data: mustJSON(session.MessageData{
					Message:  llm.Text(llm.RoleUser, p.Line),
					QueueIDs: []string{p.PendingID}}),
			}})
			parent.Broadcast(ctl.EventTurnStart, nil)
			parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "unknown", Err: "provider 500"})
		})

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainFinal)

		// the failed turn is no review point: the chain neither hands off nor
		// fails, so the tail behind it never breaks either
		require.Never(t, func() bool {
			return chainStateOf(t, m, ch.ID) != ChainFinal || len(childSubmits(child)) > 0
		}, 5*chainWindow, chainTickEvery)

		humanTurn(parent, "01U3", "01U2", "try again", "01A3", "recovered answer")
		waitChainState(t, m, ch.ID, ChainDone)
		lines := childSubmits(child)
		require.Len(t, lines, 1)
		assert.Contains(t, lines[0], "recovered answer")
		assert.NotContains(t, lines[0], "recorded answer")
	})

	t.Run("partial_failed_answer_yields", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		// the provider streamed text, then stopped with an error: the partial
		// reply is recorded, the turn ends failed
		parent.OnSubmit(func(p ctl.SubmitParams) {
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01U2", ParentID: "01A1", Type: string(session.TypeMessage),
				TS: 101, Data: mustJSON(session.MessageData{
					Message:  llm.Text(llm.RoleUser, p.Line),
					QueueIDs: []string{p.PendingID}}),
			}})
			parent.Broadcast(ctl.EventTurnStart, nil)
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01A2", ParentID: "01U2", Type: string(session.TypeMessage),
				TS: 102, Data: mustJSON(session.MessageData{
					Message: llm.Text(llm.RoleAssistant, "half an answer"), Stop: llm.StopError}),
			}})
			parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: llm.StopError.String()})
		})

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainFinal)
		require.Never(t, func() bool { return len(childSubmits(child)) > 0 },
			5*chainWindow, chainTickEvery)

		// the recovery turn's answer rides the line, the broken one never does
		humanTurn(parent, "01U3", "01A2", "finish the thought", "01A3", "whole answer")
		waitChainState(t, m, ch.ID, ChainDone)
		lines := childSubmits(child)
		require.Len(t, lines, 1)
		assert.Contains(t, lines[0], "whole answer")
		assert.NotContains(t, lines[0], "half an answer")
	})

	t.Run("second_failure_keeps_holding", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		child := chainStub(t, m, home, "01CHILDSESSION00000B")
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "error"})
		waitForStop(t, m, parent, "error")

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)

		// a recovery attempt that fails again owes another turn
		parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
			ID: "01U2", Type: string(session.TypeMessage),
			TS: time.Now().UnixMilli(), Data: mustJSON(session.MessageData{
				Message: llm.Text(llm.RoleUser, "try again")}),
		}})
		parent.Broadcast(ctl.EventTurnStart, nil)
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "unknown", Err: "provider 500"})
		require.Never(t, func() bool { return len(childSubmits(child)) > 0 },
			5*chainWindow, chainTickEvery)
		assert.Equal(t, ChainWaiting, chainStateOf(t, m, ch.ID))

		humanTurn(parent, "01U3", "01A2", "once more", "01A3", "third time")
		waitChainState(t, m, ch.ID, ChainDone)
		require.Len(t, childSubmits(child), 1)
	})

	t.Run("final_prompt_waits_out_a_failed_turn", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		// the parent sits at a failed turn when the chain is created
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "unknown", Err: "context full"})
		waitForStop(t, m, parent, "unknown")
		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
		require.NoError(t, err)

		// the chain's own prompt waits too: it runs from a review point
		require.Never(t, func() bool {
			for _, req := range parent.Received() {
				if req.Method == ctl.MethodSubmit {
					return true
				}
			}
			return false
		}, 5*chainWindow, chainTickEvery)
		assert.Equal(t, ChainWaiting, chainStateOf(t, m, ch.ID))

		parent.OnSubmit(func(p ctl.SubmitParams) {
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01U4", ParentID: "01A3", Type: string(session.TypeMessage),
				TS: 101, Data: mustJSON(session.MessageData{
					Message:  llm.Text(llm.RoleUser, p.Line),
					QueueIDs: []string{p.PendingID}}),
			}})
			parent.Broadcast(ctl.EventTurnStart, nil)
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01A4", ParentID: "01U4", Type: string(session.TypeMessage),
				TS: 102, Data: mustJSON(session.MessageData{
					Message: llm.Text(llm.RoleAssistant, "the summary")}),
			}})
			parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		})
		humanTurn(parent, "01U3", "01A1", "unblock it", "01A3", "fixed")
		waitChainState(t, m, ch.ID, ChainDone)
		require.Len(t, childSubmits(child), 1)
		assert.Contains(t, childSubmits(child)[0], "the summary")
		assert.NotContains(t, childSubmits(child)[0], "fixed")
	})

	t.Run("tool_results_never_cut_the_answer", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		// the final turn reads a file before answering: its tool call and
		// result land under the user role between the prompt and the answer
		parent.OnSubmit(func(p ctl.SubmitParams) {
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01U2", ParentID: "01A1", Type: string(session.TypeMessage),
				TS: 101, Data: mustJSON(session.MessageData{
					Message:  llm.Text(llm.RoleUser, p.Line),
					QueueIDs: []string{p.PendingID}}),
			}})
			parent.Broadcast(ctl.EventTurnStart, nil)
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01A2", ParentID: "01U2", Type: string(session.TypeMessage),
				TS: 102, Data: mustJSON(session.MessageData{Message: llm.Message{
					Role: llm.RoleAssistant, Stop: llm.StopToolUse,
					Content: llm.BlockList{llm.ToolCallBlock{ID: "t1", Name: "read"}},
				}}),
			}})
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01T2", ParentID: "01A2", Type: string(session.TypeMessage),
				TS: 103, Data: mustJSON(session.MessageData{Message: llm.Message{
					Role: llm.RoleUser,
					Content: llm.BlockList{llm.ToolResultBlock{CallID: "t1",
						Content: llm.BlockList{llm.TextBlock{Text: "file body"}}}},
				}}),
			}})
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01A3", ParentID: "01T2", Type: string(session.TypeMessage),
				TS: 104, Data: mustJSON(session.MessageData{
					Message: llm.Text(llm.RoleAssistant, "the real answer")}),
			}})
			parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		})

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainDone)

		lines := childSubmits(child)
		require.Len(t, lines, 1)
		assert.Contains(t, lines[0], "the real answer")
		assert.NotContains(t, lines[0], "recorded answer")
	})

	t.Run("sequence_holds_behind_a_failure", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		mid := chainStub(t, m, home, "01CHILDSESSION00000B")
		third := chainStub(t, m, home, "01THIRDSESSION000000C")

		parent.OnSubmit(func(p ctl.SubmitParams) {
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01U1", Type: string(session.TypeMessage),
				TS: 101, Data: mustJSON(session.MessageData{
					Message:  llm.Text(llm.RoleUser, p.Line),
					QueueIDs: []string{p.PendingID}}),
			}})
			parent.Broadcast(ctl.EventTurnStart, nil)
			parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "unknown", Err: "rate limited"})
		})
		mid.OnSubmit(func(p ctl.SubmitParams) {
			mid.Broadcast(ctl.EventTurnStart, nil)
			mid.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01M2", Type: string(session.TypeMessage),
				TS: 201, Data: mustJSON(session.MessageData{
					Message: llm.Text(llm.RoleUser, p.Line)}),
			}})
			mid.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01M3", ParentID: "01M2", Type: string(session.TypeMessage),
				TS: 202, Data: mustJSON(session.MessageData{
					Message: llm.Text(llm.RoleAssistant, "mid answer")}),
			}})
			mid.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		})

		first, err := m.CreateChain(t.Context(), parent.SessionID(), mid.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
		require.NoError(t, err)
		second, err := m.CreateChain(t.Context(), mid.SessionID(), third.SessionID(),
			ChainParams{ChildPrompt: "pick it up"})
		require.NoError(t, err)
		waitChainState(t, m, first.ID, ChainFinal)

		// neither link lands: the first owes the parent's recovery turn, the
		// second owes the first's delivery, nothing reads as broken
		require.Never(t, func() bool {
			return chainStateOf(t, m, first.ID) != ChainFinal ||
				chainStateOf(t, m, second.ID) != ChainWaiting ||
				len(childSubmits(mid)) > 0 || len(childSubmits(third)) > 0
		}, 5*chainWindow, chainTickEvery)

		humanTurn(parent, "01U2", "01U1", "retry", "01A2", "parent answer")
		waitChainState(t, m, first.ID, ChainDone)
		waitChainState(t, m, second.ID, ChainDone)
		midLines := childSubmits(mid)
		require.Len(t, midLines, 1)
		assert.Contains(t, midLines[0], "parent answer")
		require.Len(t, childSubmits(third), 1)
	})

	t.Run("digest_names_the_hold", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		child := chainStub(t, m, home, "01CHILDSESSION00000B")
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "error"})
		waitForStop(t, m, parent, "error")

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
		require.NoError(t, err)

		// both feeds name the wait on the parent alone: the row reads as a
		// failed turn to review, its outbound link as held behind that turn
		parentRow := func() Attention {
			for _, row := range m.Attention() {
				if row.SessionID == parent.SessionID() {
					return row
				}
			}
			return Attention{}
		}
		require.Eventually(t, func() bool { return parentRow().ChainHold }, 2*time.Second, testPoll)
		row := parentRow()
		assert.Equal(t, AttentionNeedsReview, row.Kind)
		assert.Equal(t, "turn failed", row.Reason)
		assert.Equal(t, ch.ID, row.DeliveringID)
		assert.True(t, row.ChainHold)
		require.Eventually(t, func() bool {
			for _, st := range m.Sessions() {
				if st.SessionID == parent.SessionID() {
					return st.ChainHold
				}
			}
			return false
		}, 2*time.Second, testPoll)
		for _, st := range m.Sessions() {
			if st.SessionID == child.SessionID() {
				assert.False(t, st.ChainHold) // the child merely waits on the link
			}
		}

		parent.OnSubmit(func(p ctl.SubmitParams) {
			parent.Broadcast(ctl.EventTurnStart, nil)
		})
		humanTurn(parent, "01U2", "", "retry", "01A2", "fixed")
		waitChainState(t, m, ch.ID, ChainFinal)
		// the chain's own turn runs now, and a running turn is no failed one
		assert.False(t, parentRow().ChainHold)
	})
}

func TestChainQueueDrop(t *testing.T) {
	t.Parallel()
	t.Run("drop_fails_final_wait", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		// the final submit queues like a real accept, and never commits
		parent.OnSubmit(func(p ctl.SubmitParams) {
			parent.Broadcast(ctl.EventQueued, ctl.QueuedData{
				Rows: []ctl.QueueRow{{ID: p.PendingID, Text: p.Line}}})
		})

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainFinal)

		// the queued prompt is cleared by hand: the announcement resolves the
		// wait instead of leaving it outlive its submit on a live parent
		parent.Broadcast(ctl.EventQueueDropped, ctl.QueueDroppedData{
			Rows: []ctl.QueueRow{{ID: chainFinalPendingID(ch.ID, 1)}}, Cause: "interrupt"})
		landed := waitChainState(t, m, ch.ID, ChainFailed)
		assert.Equal(t, "final prompt dropped (interrupt)", landed.Reason)
		assert.Empty(t, childSubmits(child))
	})

	t.Run("drop_fails_waiting_submit", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		// the submit reply can lose the race to the drop event: the registry
		// resolves the row on a waiting run too, not only a final one
		parent.Broadcast(ctl.EventTurnStart, nil)
		waitForRunning(t, m, parent, true)
		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
		require.NoError(t, err)
		require.Never(t, func() bool { return chainStateOf(t, m, ch.ID) != ChainWaiting },
			3*chainWindow, chainTickEvery)

		m.chainQueueDropped(parent.SessionID(),
			[]ctl.QueueRow{{ID: chainFinalPendingID(ch.ID, 1)}}, "interrupt")
		landed := waitChainState(t, m, ch.ID, ChainFailed)
		assert.Equal(t, "final prompt dropped (interrupt)", landed.Reason)
	})

	t.Run("unrelated_row_ignored", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		parent.OnSubmit(func(p ctl.SubmitParams) {
			parent.Broadcast(ctl.EventQueued, ctl.QueuedData{Rows: []ctl.QueueRow{
				{ID: p.PendingID, Text: p.Line}, {ID: "q9", Text: "human prompt"}}})
		})

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainFinal)

		// a drop naming another row says nothing about the chain's own
		parent.Broadcast(ctl.EventQueueDropped, ctl.QueueDroppedData{
			Rows: []ctl.QueueRow{{ID: "q9"}}, Cause: "recalled"})
		require.Never(t, func() bool { return chainStateOf(t, m, ch.ID) != ChainFinal },
			3*chainWindow, chainTickEvery)
	})

	t.Run("bare_chain_ignored", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		parent.Broadcast(ctl.EventTurnStart, nil) // hold the bare chain in waiting
		waitForRunning(t, m, parent, true)
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)
		require.Never(t, func() bool { return chainStateOf(t, m, ch.ID) != ChainWaiting },
			3*chainWindow, chainTickEvery)

		// a bare chain submits no final prompt, so no queue row answers to it
		m.chainQueueDropped(parent.SessionID(),
			[]ctl.QueueRow{{ID: chainFinalPendingID(ch.ID, 1)}}, "interrupt")
		require.Never(t, func() bool { return chainStateOf(t, m, ch.ID) != ChainWaiting },
			3*chainWindow, chainTickEvery)
	})

	t.Run("drop_breaks_the_tail", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		mid := chainStub(t, m, home, "01CHILDSESSION00000B")
		third := chainStub(t, m, home, "01THIRDSESSION000000C")

		parent.OnSubmit(func(p ctl.SubmitParams) {
			parent.Broadcast(ctl.EventQueued, ctl.QueuedData{
				Rows: []ctl.QueueRow{{ID: p.PendingID, Text: p.Line}}})
		})

		first, err := m.CreateChain(t.Context(), parent.SessionID(), mid.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
		require.NoError(t, err)
		second, err := m.CreateChain(t.Context(), mid.SessionID(), third.SessionID(),
			ChainParams{ChildPrompt: "pick it up"})
		require.NoError(t, err)
		waitChainState(t, m, first.ID, ChainFinal)

		parent.Broadcast(ctl.EventQueueDropped, ctl.QueueDroppedData{
			Rows: []ctl.QueueRow{{ID: chainFinalPendingID(first.ID, 1)}}, Cause: "rewind"})
		landed := waitChainState(t, m, first.ID, ChainFailed)
		tail := waitChainState(t, m, second.ID, ChainFailed)
		assert.Equal(t, "final prompt dropped (rewind)", landed.Reason)
		assert.Equal(t, "upstream final prompt dropped (rewind)", tail.Reason)
		assert.Empty(t, childSubmits(mid))
		assert.Empty(t, childSubmits(third))
	})
}

func TestChainFinalRowLost(t *testing.T) {
	t.Parallel()
	t.Run("lost_row_rewinds_and_reruns", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		var calls int
		var pendings []string
		parent.OnSubmit(func(p ctl.SubmitParams) {
			calls++
			pendings = append(pendings, p.PendingID)
			parent.Broadcast(ctl.EventQueued, ctl.QueuedData{
				Rows: []ctl.QueueRow{{ID: p.PendingID, Text: p.Line}}})
			if calls == 1 {
				return // the row queues, then the connection re-anchors without it
			}
			parent.Broadcast(ctl.EventTurnStart, nil)
			parent.Broadcast(ctl.EventQueued, ctl.QueuedData{}) // the turn takes the row
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01U2", ParentID: "01A1", Type: string(session.TypeMessage),
				TS: 101, Data: mustJSON(session.MessageData{
					Message:  llm.Text(llm.RoleUser, p.Line),
					QueueIDs: []string{p.PendingID}}),
			}})
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01A2", ParentID: "01U2", Type: string(session.TypeMessage),
				TS: 102, Data: mustJSON(session.MessageData{
					Message: llm.Text(llm.RoleAssistant, "second answer")}),
			}})
			parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		})

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainFinal)
		require.Eventually(t, func() bool { // the row sits queued in the live view
			for _, s := range m.Sessions() {
				if s.SessionID == parent.SessionID() {
					return s.Queued == 1
				}
			}
			return false
		}, 2*time.Second, testPoll)
		require.Len(t, pendings, 1)

		// the queue re-anchors empty: the row left without a commit and no
		// turn runs, so the prompt runs again on a fresh attempt id
		parent.Broadcast(ctl.EventQueued, ctl.QueuedData{})
		waitChainState(t, m, ch.ID, ChainDone)

		require.Len(t, pendings, 2)
		assert.Equal(t, chainFinalPendingID(ch.ID, 1), pendings[0])
		assert.Equal(t, chainFinalPendingID(ch.ID, 2), pendings[1])
		require.Len(t, childSubmits(child), 1)
		assert.Contains(t, childSubmits(child)[0], "second answer")
	})

	t.Run("queued_row_keeps_waiting", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		parent.OnSubmit(func(p ctl.SubmitParams) {
			parent.Broadcast(ctl.EventQueued, ctl.QueuedData{
				Rows: []ctl.QueueRow{{ID: p.PendingID, Text: p.Line}}})
		})

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainFinal)

		// the row still sits queued: the commit is merely in flight
		require.Never(t, func() bool { return chainStateOf(t, m, ch.ID) != ChainFinal },
			5*chainWindow, chainTickEvery)
		assert.Empty(t, childSubmits(child))
	})

	t.Run("running_turn_keeps_waiting", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		// the row was taken for a turn that has not committed yet
		parent.OnSubmit(func(p ctl.SubmitParams) {
			parent.Broadcast(ctl.EventTurnStart, nil)
		})

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainFinal)

		// a live turn may still earn the commit: the loss needs a quiet parent
		require.Never(t, func() bool { return chainStateOf(t, m, ch.ID) != ChainFinal },
			5*chainWindow, chainTickEvery)

		parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
			ID: "01U2", ParentID: "01A1", Type: string(session.TypeMessage),
			TS: 101, Data: mustJSON(session.MessageData{
				Message:  llm.Text(llm.RoleUser, "summarize"),
				QueueIDs: []string{chainFinalPendingID(ch.ID, 1)}}),
		}})
		parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
			ID: "01A2", ParentID: "01U2", Type: string(session.TypeMessage),
			TS: 102, Data: mustJSON(session.MessageData{
				Message: llm.Text(llm.RoleAssistant, "late answer")}),
		}})
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		waitChainState(t, m, ch.ID, ChainDone)
		require.Len(t, childSubmits(child), 1)
		assert.Contains(t, childSubmits(child)[0], "late answer")
	})
}

// TestChainSequence pins the ordering contract across stacked links: a link
// fires only after the link behind it delivered, and a link that dies without
// delivering breaks the tail instead of letting it read the shared session as
// idle and fire early.
// TestChainCommandContext covers the optional pre-delivery command: its
// output rides ahead of the child line in the jobs' pre-run format, run in
// the child's workspace, and a failed command still delivers.
func TestChainCommandContext(t *testing.T) {
	t.Parallel()
	t.Run("output_rides_the_bare_line", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		ws := t.TempDir()
		require.NoError(t, os.WriteFile(filepath.Join(ws, "marker.txt"), []byte("spot me"), 0o600))
		child := chainStubWorkspace(t, m, home, "01CHILDSESSION00000B", ws)

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue from here", PendingID: "pd1", Command: "cat marker.txt"})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainDone)

		lines := childSubmits(child)
		require.Len(t, lines, 1)
		assert.Equal(t,
			"Pre-run command `cat marker.txt` succeeded; its output:\n\nspot me\n\n---\n\ncontinue from here",
			lines[0])
	})

	t.Run("failed_command_still_delivers", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "carry on", Command: "exit 3"})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainDone)

		// the failure never vetoes the handoff, the outcome line carries it
		lines := childSubmits(child)
		require.Len(t, lines, 1)
		assert.True(t, strings.HasPrefix(lines[0],
			"Pre-run command `exit 3` failed with exit 3; its output:\n\n"))
		assert.True(t, strings.HasSuffix(lines[0], "\n\n---\n\ncarry on"))
	})

	t.Run("block_rides_ahead_of_the_handoff", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		parent.OnSubmit(func(p ctl.SubmitParams) {
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01U2", ParentID: "01A1", Type: string(session.TypeMessage),
				TS: 101, Data: mustJSON(session.MessageData{
					Message:  llm.Text(llm.RoleUser, p.Line),
					QueueIDs: []string{p.PendingID}}),
			}})
			parent.Broadcast(ctl.EventTurnStart, nil)
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01A2", ParentID: "01U2", Type: string(session.TypeMessage),
				TS: 102, Data: mustJSON(session.MessageData{
					Message: llm.Text(llm.RoleAssistant, "fresh answer")}),
			}})
			parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		})

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue", Command: "echo ctx"})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainDone)

		lines := childSubmits(child)
		require.Len(t, lines, 1)
		// the block rides ahead of the child prompt, past the handoff header,
		// so the composed line still parses as chained
		assert.True(t, strings.HasPrefix(lines[0], chainLineHeader+"\n"))
		assert.Contains(t, lines[0],
			chainLineSep+"Pre-run command `echo ctx` succeeded; its output:\n\nctx\n\n---\n\ncontinue")
		assert.Contains(t, lines[0], "fresh answer")
	})

	t.Run("edit_swaps_the_command", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		parent.Broadcast(ctl.EventTurnStart, nil) // hold the chain in waiting
		waitForRunning(t, m, parent, true)
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "go", Command: "echo first"})
		require.NoError(t, err)
		_, err = m.UpdateChain(t.Context(), ch.ID,
			ChainParams{ChildPrompt: "go", Command: "echo second"})
		require.NoError(t, err)
		got, ok := m.Chain(ch.ID)
		require.True(t, ok)
		assert.Equal(t, "echo second", got.Command)

		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		waitChainState(t, m, ch.ID, ChainDone)
		lines := childSubmits(child)
		require.Len(t, lines, 1)
		assert.Contains(t, lines[0], "echo second")
		assert.NotContains(t, lines[0], "echo first")
	})

	t.Run("rejects_an_oversize_command", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		child := chainStub(t, m, home, "01CHILDSESSION00000B")
		_, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "go", Command: strings.Repeat("x", chainCommandMax+1)})
		assert.ErrorIs(t, err, ErrChainInvalid)
	})
}

func TestChainSequence(t *testing.T) {
	t.Parallel()
	t.Run("upstream_child_exit_breaks_the_tail", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		parent.Broadcast(ctl.EventTurnStart, nil) // the root is still working
		waitForRunning(t, m, parent, true)
		mid := chainStub(t, m, home, "01CHILDSESSION00000B")
		third := chainStub(t, m, home, "01THIRDSESSION000000C")

		first, err := m.CreateChain(t.Context(), parent.SessionID(), mid.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)
		second, err := m.CreateChain(t.Context(), mid.SessionID(), third.SessionID(),
			ChainParams{ChildPrompt: "pick it up"})
		require.NoError(t, err)

		// the root's turn ends, the first link moves to deliver, then the mid
		// session dies before the handoff lands
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		waitChainState(t, m, first.ID, ChainDelivering)
		mid.Exit("done")
		waitForState(t, m, mid.SessionID(), ChildExited)
		failed := waitChainState(t, m, first.ID, ChainFailed)
		assert.Equal(t, "child exited", failed.Reason)

		// the break cascades: the deep link dies with its upstream, the third
		// session never runs the queued line
		broken := waitChainState(t, m, second.ID, ChainFailed)
		assert.Equal(t, "upstream child exited", broken.Reason)
		assert.Empty(t, childSubmits(third))
	})

	t.Run("upstream_cancel_breaks_the_tail", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		parent.Broadcast(ctl.EventTurnStart, nil)
		waitForRunning(t, m, parent, true)
		mid := chainStub(t, m, home, "01CHILDSESSION00000B")
		third := chainStub(t, m, home, "01THIRDSESSION000000C")

		first, err := m.CreateChain(t.Context(), parent.SessionID(), mid.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)
		second, err := m.CreateChain(t.Context(), mid.SessionID(), third.SessionID(),
			ChainParams{ChildPrompt: "pick it up"})
		require.NoError(t, err)

		require.NoError(t, m.CancelChain(t.Context(), first.ID))
		waitChainState(t, m, second.ID, ChainCanceled)

		// the queued line behind a canceled link never runs, the root keeps working
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		require.Never(t, func() bool { return len(childSubmits(third)) > 0 },
			5*chainWindow, chainTickEvery)
	})

	t.Run("cascades_through_every_stacked_link", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		parent.Broadcast(ctl.EventTurnStart, nil) // the root never finishes
		waitForRunning(t, m, parent, true)
		mid := chainStub(t, m, home, "01CHILDSESSION00000B")
		third := chainStub(t, m, home, "01THIRDSESSION000000C")
		fourth := chainStub(t, m, home, "01FOURTHSESSION00000D")

		first, err := m.CreateChain(t.Context(), parent.SessionID(), mid.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)
		_, err = m.CreateChain(t.Context(), mid.SessionID(), third.SessionID(),
			ChainParams{ChildPrompt: "pick it up"})
		require.NoError(t, err)
		tail, err := m.CreateChain(t.Context(), third.SessionID(), fourth.SessionID(),
			ChainParams{ChildPrompt: "finish it"})
		require.NoError(t, err)

		// the head of the line breaks, the whole tail lands canceled with it
		require.NoError(t, m.CancelChain(t.Context(), first.ID))
		broken := waitChainState(t, m, tail.ID, ChainCanceled)
		assert.Equal(t, "upstream canceled", broken.Reason)
		assert.Empty(t, childSubmits(fourth))
	})
}

func TestChainDigestFold(t *testing.T) {
	t.Parallel()
	m, parent, home := newChainFleet(t)
	parent.Broadcast(ctl.EventTurnStart, nil)
	waitForRunning(t, m, parent, true)
	child := chainStub(t, m, home, "01CHILDSESSION00000B")

	ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
		ChainParams{FinalPrompt: "wrap up", ChildPrompt: "continue"})
	require.NoError(t, err)

	// waiting: both endpoints badge their link, the child waits on the parent
	// and the parent names the child it will feed
	require.Eventually(t, func() bool {
		for _, row := range m.Attention() {
			if row.SessionID == child.SessionID() {
				return row.ChainedOn == parent.SessionID() && row.ChainedOnID == ch.ID
			}
		}
		return false
	}, 2*time.Second, testPoll)
	for _, row := range m.Attention() {
		if row.SessionID == child.SessionID() {
			assert.Equal(t, AttentionAwaiting, row.Kind)
			// chain facts are additive, the row's own reason stays untouched
			assert.Equal(t, "waiting for a prompt", row.Reason)
		}
		if row.SessionID == parent.SessionID() {
			assert.Equal(t, child.SessionID(), row.DeliveringTo)
			assert.Equal(t, ch.ID, row.DeliveringID)
		}
	}
	for _, st := range m.Sessions() {
		if st.SessionID == child.SessionID() {
			assert.Equal(t, ch.ID, st.ChainedOnID)
			assert.Equal(t, parent.SessionID(), st.ChainedOn)
		}
	}

	// once the final prompt runs, the parent carries the delivering fact
	parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
	require.Eventually(t, func() bool {
		for _, row := range m.Attention() {
			if row.SessionID == parent.SessionID() {
				return row.DeliveringTo == child.SessionID()
			}
		}
		return false
	}, 2*time.Second, testPoll)
}

func TestChainFoldUnit(t *testing.T) {
	t.Parallel()

	t.Run("inbound_fold_keeps_the_row_reason", func(t *testing.T) {
		row := Attention{digestFacts: digestFacts{SessionID: "01C"}, Kind: AttentionAwaiting,
			Reason: "waiting for a prompt"}
		foldChainFacts(&row.digestFacts, chainFold{inbound: "01P", inboundID: "chn_1"})
		assert.Equal(t, "waiting for a prompt", row.Reason)
		assert.Equal(t, "01P", row.ChainedOn)
		assert.Equal(t, "chn_1", row.ChainedOnID)
	})

	t.Run("busy_row_keeps_its_kind", func(t *testing.T) {
		row := Attention{digestFacts: digestFacts{SessionID: "01C"}, Kind: AttentionWorking,
			Reason: "compiling"}
		foldChainFacts(&row.digestFacts, chainFold{inbound: "01P", inboundID: "chn_1"})
		assert.Equal(t, AttentionWorking, row.Kind)
		assert.Equal(t, "compiling", row.Reason)
	})

	t.Run("delivering_fold_names_the_child", func(t *testing.T) {
		row := Attention{digestFacts: digestFacts{SessionID: "01P"}, Kind: AttentionWorking}
		foldChainFacts(&row.digestFacts, chainFold{outbound: "01C", outboundID: "chn_1"})
		assert.Equal(t, "01C", row.DeliveringTo)
		assert.Equal(t, "chn_1", row.DeliveringID)
		assert.Empty(t, row.ChainedOn)
	})

	t.Run("failure_fold_carries_the_cause_on_both_roles", func(t *testing.T) {
		child := Attention{digestFacts: digestFacts{SessionID: "01C"}, Kind: AttentionAwaiting}
		foldChainFacts(&child.digestFacts, chainFold{
			inbound: "01P", inboundID: "chn_1", inboundFailed: true, failure: "child exited",
		})
		parent := Attention{digestFacts: digestFacts{SessionID: "01P"}, Kind: AttentionWorking}
		foldChainFacts(&parent.digestFacts, chainFold{
			outbound: "01C", outboundID: "chn_1", failure: "child exited",
		})
		assert.Equal(t, "child exited", child.ChainFailure)
		assert.Equal(t, "child exited", parent.ChainFailure)
		assert.Equal(t, "01C", parent.DeliveringTo)
		// only the child's fold names a dead inbound link
		assert.True(t, child.ChainedOnFailed)
		assert.False(t, parent.ChainedOnFailed)
	})

	t.Run("failed_inbound_names_the_dead_link", func(t *testing.T) {
		row := Attention{digestFacts: digestFacts{SessionID: "01M"}, Kind: AttentionAwaiting}
		foldChainFacts(&row.digestFacts, chainFold{
			inbound: "01A", inboundID: "chn_a", inboundFailed: true, failure: "parent exited",
			outbound: "01Z", outboundID: "chn_z",
		})
		assert.Equal(t, "01A", row.ChainedOn)
		assert.True(t, row.ChainedOnFailed)
		assert.Equal(t, "parent exited", row.ChainFailure)
		assert.Equal(t, "01Z", row.DeliveringTo)
	})

	t.Run("failed_outbound_leaves_the_inbound_live", func(t *testing.T) {
		row := Attention{digestFacts: digestFacts{SessionID: "01M"}, Kind: AttentionAwaiting}
		foldChainFacts(&row.digestFacts, chainFold{
			inbound: "01A", inboundID: "chn_a",
			outbound: "01Z", outboundID: "chn_z",
			failure: "child exited",
		})
		assert.Equal(t, "01A", row.ChainedOn)
		assert.False(t, row.ChainedOnFailed)
		assert.Equal(t, "01Z", row.DeliveringTo)
		assert.Equal(t, "child exited", row.ChainFailure)
	})

	t.Run("held_fold_marks_only_the_parent", func(t *testing.T) {
		parent := Attention{digestFacts: digestFacts{SessionID: "01P"}, Kind: AttentionNeedsReview}
		foldChainFacts(&parent.digestFacts, chainFold{outbound: "01C", outboundID: "chn_1", held: true})
		assert.Equal(t, "01C", parent.DeliveringTo)
		assert.True(t, parent.ChainHold)
		child := Attention{digestFacts: digestFacts{SessionID: "01C"}, Kind: AttentionAwaiting}
		foldChainFacts(&child.digestFacts, chainFold{inbound: "01P", inboundID: "chn_1"})
		assert.False(t, child.ChainHold)
	})

	t.Run("dual_role_folds_stack", func(t *testing.T) {
		row := Attention{digestFacts: digestFacts{SessionID: "01M"}, Kind: AttentionAwaiting}
		foldChainFacts(&row.digestFacts, chainFold{
			inbound: "01A", inboundID: "chn_a",
			outbound: "01Z", outboundID: "chn_z",
		})
		assert.Equal(t, "01A", row.ChainedOn)
		assert.Equal(t, "chn_a", row.ChainedOnID)
		assert.Equal(t, "01Z", row.DeliveringTo)
		assert.Equal(t, "chn_z", row.DeliveringID)
	})
}

func TestChainFolds(t *testing.T) {
	t.Parallel()

	now := time.Now().UnixMilli()
	stale := now - 2*chainFailedNotice.Milliseconds()

	// registry builds a manager holding synthetic chain runs
	registry := func(t *testing.T, runs ...chainRun) *Manager {
		t.Helper()
		m := New(Options{Log: testLogger(), Store: newMemStore(), Discover: noLive, SavedSessions: noSaved})
		for i := range runs {
			m.chains[runs[i].ch.ID] = &runs[i]
		}
		return m
	}
	// failedTurn registers an actor whose last turn failed, the fact a live
	// link's hold reads
	failedTurn := func(m *Manager, sessionID string) {
		a := &sessionActor{key: actorKey{sessionID: sessionID, token: "t"}}
		a.status.Store(&Status{
			digestFacts: digestFacts{SessionID: sessionID, LastStopErr: "provider 500"},
			served:      true,
			State:       ChildOnline,
		})
		m.actors[a.key] = a
	}

	t.Run("folds_live_chain_both_endpoints", func(t *testing.T) {
		m := registry(t, chainRun{ch: Chain{ID: "chn_1", CreatedAt: 1, ParentID: "01P", ChildID: "01C",
			State: ChainWaiting, UpdatedAt: now}})
		assert.Equal(t, map[string]chainFold{
			"01C": {inbound: "01P", inboundID: "chn_1"},
			"01P": {outbound: "01C", outboundID: "chn_1"},
		}, m.chainFolds())
	})

	t.Run("folds_fresh_failure_both_endpoints", func(t *testing.T) {
		m := registry(t, chainRun{ch: Chain{ID: "chn_1", CreatedAt: 1, ParentID: "01P", ChildID: "01C",
			State: ChainFailed, Reason: "child exited", UpdatedAt: now}})
		assert.Equal(t, map[string]chainFold{
			"01C": {inbound: "01P", inboundID: "chn_1", inboundFailed: true, failure: "child exited"},
			"01P": {outbound: "01C", outboundID: "chn_1", failure: "child exited"},
		}, m.chainFolds())
	})

	t.Run("stale_and_quiet_stay_quiet", func(t *testing.T) {
		m := registry(t,
			chainRun{ch: Chain{ID: "chn_1", CreatedAt: 1, ParentID: "01P", ChildID: "01C",
				State: ChainFailed, Reason: "child exited", UpdatedAt: stale}},
			chainRun{ch: Chain{ID: "chn_2", CreatedAt: 2, ParentID: "01P", ChildID: "01D",
				State: ChainCanceled, UpdatedAt: now}},
			chainRun{ch: Chain{ID: "chn_3", CreatedAt: 3, ParentID: "01P", ChildID: "01E",
				State: ChainDone, UpdatedAt: now}},
		)
		assert.Empty(t, m.chainFolds())
	})

	t.Run("live_link_holds_the_slot", func(t *testing.T) {
		// a failed link inside its notice window beside its replacement: the
		// live one keeps naming the delivery the picker and cycle walk read,
		// the failure still rides the row
		m := registry(t,
			chainRun{ch: Chain{ID: "chn_live", CreatedAt: 1, ParentID: "01P2", ChildID: "01C",
				State: ChainWaiting, UpdatedAt: now}},
			chainRun{ch: Chain{ID: "chn_dead", CreatedAt: 2, ParentID: "01P1", ChildID: "01C",
				State: ChainFailed, Reason: "parent exited", UpdatedAt: now}},
		)
		assert.Equal(t, chainFold{inbound: "01P2", inboundID: "chn_live",
			failure: "parent exited"}, m.chainFolds()["01C"])
		// the dead link's own row carries its failure with its own ids
		assert.Equal(t, chainFold{outbound: "01C", outboundID: "chn_dead",
			failure: "parent exited"}, m.chainFolds()["01P1"])
	})

	t.Run("live_outbound_holds_the_slot", func(t *testing.T) {
		m := registry(t,
			chainRun{ch: Chain{ID: "chn_live", CreatedAt: 1, ParentID: "01P", ChildID: "01C2",
				State: ChainDelivering, UpdatedAt: now}},
			chainRun{ch: Chain{ID: "chn_dead", CreatedAt: 2, ParentID: "01P", ChildID: "01C1",
				State: ChainFailed, Reason: "child exited", UpdatedAt: now}},
		)
		assert.Equal(t, chainFold{outbound: "01C2", outboundID: "chn_live",
			failure: "child exited"}, m.chainFolds()["01P"])
		assert.Equal(t, chainFold{inbound: "01P", inboundID: "chn_dead",
			inboundFailed: true, failure: "child exited"}, m.chainFolds()["01C1"])
	})

	t.Run("freshest_failure_wins", func(t *testing.T) {
		m := registry(t,
			chainRun{ch: Chain{ID: "chn_old", CreatedAt: 1, ParentID: "01P1", ChildID: "01C",
				State: ChainFailed, Reason: "parent exited", UpdatedAt: now - 30_000}},
			chainRun{ch: Chain{ID: "chn_new", CreatedAt: 2, ParentID: "01P2", ChildID: "01C",
				State: ChainFailed, Reason: "child exited", UpdatedAt: now}},
		)
		assert.Equal(t, chainFold{inbound: "01P2", inboundID: "chn_new",
			inboundFailed: true, failure: "child exited"}, m.chainFolds()["01C"])
	})

	t.Run("oldest_sibling_names_the_slot", func(t *testing.T) {
		// registry order shuffled, creation order decides
		m := registry(t,
			chainRun{ch: Chain{ID: "chn_2", CreatedAt: 2, ParentID: "01P", ChildID: "01C2",
				State: ChainWaiting, UpdatedAt: now}},
			chainRun{ch: Chain{ID: "chn_1", CreatedAt: 1, ParentID: "01P", ChildID: "01C1",
				State: ChainWaiting, UpdatedAt: now}},
		)
		assert.Equal(t, chainFold{outbound: "01C1", outboundID: "chn_1"}, m.chainFolds()["01P"])
	})

	t.Run("hold_adds_across_siblings", func(t *testing.T) {
		m := registry(t,
			chainRun{ch: Chain{ID: "chn_1", CreatedAt: 1, ParentID: "01P", ChildID: "01C1",
				State: ChainWaiting, UpdatedAt: now}},
			chainRun{ch: Chain{ID: "chn_2", CreatedAt: 2, ParentID: "01P", ChildID: "01C2",
				State: ChainWaiting, UpdatedAt: now}},
		)
		failedTurn(m, "01P")
		assert.Equal(t, chainFold{outbound: "01C1", outboundID: "chn_1", held: true},
			m.chainFolds()["01P"])
	})

	t.Run("unheld_sibling_keeps_the_hold", func(t *testing.T) {
		m := registry(t,
			chainRun{ch: Chain{ID: "chn_1", CreatedAt: 1, ParentID: "01P", ChildID: "01C1",
				State: ChainWaiting, UpdatedAt: now}},
			chainRun{ch: Chain{ID: "chn_2", CreatedAt: 2, ParentID: "01P", ChildID: "01C2",
				State: ChainDelivering, UpdatedAt: now}}, // past its gate, never held
		)
		failedTurn(m, "01P")
		assert.Equal(t, chainFold{outbound: "01C1", outboundID: "chn_1", held: true},
			m.chainFolds()["01P"])
	})

	t.Run("clean_turn_carries_no_hold", func(t *testing.T) {
		m := registry(t, chainRun{ch: Chain{ID: "chn_1", CreatedAt: 1, ParentID: "01P", ChildID: "01C",
			State: ChainWaiting, UpdatedAt: now}})
		assert.Equal(t, chainFold{outbound: "01C", outboundID: "chn_1"}, m.chainFolds()["01P"])
	})

	t.Run("failure_names_the_freshest_link", func(t *testing.T) {
		m := registry(t,
			chainRun{ch: Chain{ID: "chn_in", CreatedAt: 1, ParentID: "01A", ChildID: "01M",
				State: ChainFailed, Reason: "parent exited", UpdatedAt: now}},
			chainRun{ch: Chain{ID: "chn_out", CreatedAt: 2, ParentID: "01M", ChildID: "01Z",
				State: ChainFailed, Reason: "child exited", UpdatedAt: now + 1}},
		)
		// both links ride a slot, the fresher failure names the line
		assert.Equal(t, chainFold{
			inbound: "01A", inboundID: "chn_in", inboundFailed: true, failure: "child exited",
			outbound: "01Z", outboundID: "chn_out",
		}, m.chainFolds()["01M"])
	})

	t.Run("dual_roles_stack", func(t *testing.T) {
		m := registry(t,
			chainRun{ch: Chain{ID: "chn_a", CreatedAt: 1, ParentID: "01A", ChildID: "01M",
				State: ChainWaiting, UpdatedAt: now}},
			chainRun{ch: Chain{ID: "chn_z", CreatedAt: 2, ParentID: "01M", ChildID: "01Z",
				State: ChainDelivering, UpdatedAt: now}},
		)
		assert.Equal(t, chainFold{
			inbound: "01A", inboundID: "chn_a",
			outbound: "01Z", outboundID: "chn_z",
		}, m.chainFolds()["01M"])
	})
}

// chainFleetConfig names the tuned fields every chain fleet shares.
type chainFleetConfig struct {
	store    *memStore
	grace    time.Duration
	parkIdle time.Duration
}

// startChainFleetAt starts a manager over an existing isolated home.
func startChainFleetAt(t *testing.T, cfg chainFleetConfig, home string) *Manager {
	t.Helper()
	park := cfg.parkIdle
	if park == 0 {
		park = chainWindow
	}
	m := New(Options{
		Log:            testLogger(),
		Discover:       discoverAt(home),
		SavedSessions:  savedAt(home),
		PollInterval:   testPoll,
		BackoffBase:    testBackoff,
		BackoffMax:     testBackoffHi,
		ParkIdleWindow: park,
		ChainPoll:      chainTickEvery,
		Store:          cfg.store,
		ChainGrace:     cfg.grace,
	})
	m.Start(t.Context())
	t.Cleanup(m.Stop)
	return m
}

// queuedEntry builds one user entry landed under a submit's pending id.
func queuedEntry(t *testing.T, id, parent, pendingID, text string) session.Entry {
	t.Helper()
	return mustEntry(t, id, parent, session.TypeMessage, session.MessageData{
		Message: llm.Text(llm.RoleUser, text), QueueIDs: []string{pendingID},
	})
}

// finalPromptEntry builds the user entry a landed final submit commits,
// carrying the chain's pending id for restart recovery. Attempt 1 is the
// first run, the one a fresh chain and every pre-attempt transcript carry.
func finalPromptEntry(t *testing.T, id, parent, chainID, text string) session.Entry {
	t.Helper()
	return queuedEntry(t, id, parent, chainFinalPendingID(chainID, 1), text)
}

// chainPersistStub starts one serving stub with its own transcript file, so
// sibling stubs never truncate each other's recordings across restarts.
func chainPersistStub(t *testing.T, home, sessionID, transcript string,
	entries ...session.Entry,
) *fleettest.Stub {
	t.Helper()
	f := fleettest.New(t, home, fleettest.Options{SessionID: sessionID, Transcript: transcript})
	f.SetSnapshot(ctl.State{Session: ctl.Session{ID: f.SessionID()}})
	if len(entries) > 0 {
		f.WriteTranscript(t, entries...)
	}
	f.WriteRegistry(t, os.Getpid(), time.Now())
	return f
}

func TestChainPersistence(t *testing.T) {
	t.Parallel()
	t.Run("waiting_chain_survives_restart_and_delivers", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		store := newMemStore()
		parent := chainPersistStub(t, home, "01PARENTSESSION00000A", "parent.jsonl",
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainPersistStub(t, home, "01CHILDSESSION00000B", "child.jsonl")
		child.SetSnapshot(ctl.State{Session: ctl.Session{ID: child.SessionID()}})
		child.WriteRegistry(t, os.Getpid(), time.Now())

		m1 := startChainFleetAt(t, chainFleetConfig{store: store, grace: 250 * time.Millisecond}, home)
		waitForState(t, m1, parent.SessionID(), ChildOnline)
		waitForState(t, m1, child.SessionID(), ChildOnline)
		parent.Broadcast(ctl.EventTurnStart, nil) // hold the chain in waiting
		waitForRunning(t, m1, parent, true)

		ch, err := m1.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue", PendingID: "pd1"})
		require.NoError(t, err)
		require.Equal(t, ChainWaiting, store.chainRow(ch.ID).State)
		m1.Stop()

		m2 := startChainFleetAt(t, chainFleetConfig{store: store, grace: 250 * time.Millisecond}, home)
		waitForState(t, m2, parent.SessionID(), ChildOnline)
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		waitChainState(t, m2, ch.ID, ChainDone)

		lines := childSubmits(child)
		require.Len(t, lines, 1) // the restart never repeats the delivery
		assert.Equal(t, "continue", lines[0])
		assert.Equal(t, ChainDone, store.chainRow(ch.ID).State)
	})

	t.Run("final_chain_restart_collects_by_entry_id", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		store := newMemStore()
		parent := chainPersistStub(t, home, "01PARENTSESSION00000A", "parent.jsonl",
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "old answer"))
		child := chainPersistStub(t, home, "01CHILDSESSION00000B", "child.jsonl")

		m1 := startChainFleetAt(t, chainFleetConfig{store: store, grace: 250 * time.Millisecond}, home)
		waitForState(t, m1, parent.SessionID(), ChildOnline)
		parent.OnSubmit(func(p ctl.SubmitParams) {
			// the final prompt landed, its turn is still running
			parent.Broadcast(ctl.EventTurnStart, nil)
		})

		ch, err := m1.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue", PendingID: "pd1"})
		require.NoError(t, err)
		waitChainState(t, m1, ch.ID, ChainFinal)
		m1.Stop()

		// the turn ran and ended while the service was down: the transcript
		// alone carries the final prompt's answer
		parent.WriteTranscript(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "old answer"),
			finalPromptEntry(t, "01B1", "01A1", ch.ID, "summarize"),
			assistantEntry(t, "01B2", "01B1", "fresh answer"))

		m2 := startChainFleetAt(t, chainFleetConfig{store: store, grace: 250 * time.Millisecond}, home)
		waitChainState(t, m2, ch.ID, ChainDone)

		lines := childSubmits(child)
		require.Len(t, lines, 1)
		assert.Contains(t, lines[0], "fresh answer") // the post-final response, not the old one
		assert.NotContains(t, lines[0], "old answer")
	})

	t.Run("restored_final_holds_on_a_recorded_failure", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		store := newMemStore()
		parent := chainPersistStub(t, home, "01PARENTSESSION00000A", "parent.jsonl",
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainPersistStub(t, home, "01CHILDSESSION00000B", "child.jsonl")

		m1 := startChainFleetAt(t, chainFleetConfig{store: store, grace: 250 * time.Millisecond}, home)
		waitForState(t, m1, parent.SessionID(), ChildOnline)
		parent.OnSubmit(func(p ctl.SubmitParams) {
			// the final prompt lands and its turn fails with a partial answer
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01B1", ParentID: "01A1", Type: string(session.TypeMessage),
				TS: 101, Data: mustJSON(session.MessageData{
					Message:  llm.Text(llm.RoleUser, p.Line),
					QueueIDs: []string{p.PendingID}}),
			}})
			parent.Broadcast(ctl.EventTurnStart, nil)
			parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "unknown", Err: "provider 500"})
		})
		ch, err := m1.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue", PendingID: "pd1"})
		require.NoError(t, err)
		waitChainState(t, m1, ch.ID, ChainFinal)
		m1.Stop()

		// the failure left its trace in the recording: the prompt landed, the
		// partial reply stopped with an error
		parent.WriteTranscript(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"),
			finalPromptEntry(t, "01B1", "01A1", ch.ID, "summarize"),
			failedEntry(t, "01B2", "01B1", "half an answer"))

		m2 := startChainFleetAt(t, chainFleetConfig{store: store, grace: 250 * time.Millisecond}, home)
		waitForState(t, m2, parent.SessionID(), ChildOnline)
		waitForState(t, m2, child.SessionID(), ChildOnline)

		// the restored chain reads the recorded failure and holds: the prompt
		// never re-runs, the partial reply never hands off
		require.Never(t, func() bool {
			return chainStateOf(t, m2, ch.ID) != ChainFinal || len(childSubmits(child)) > 0
		}, 5*chainWindow, chainTickEvery)
		submits := 0
		for _, req := range parent.Received() {
			if req.Method == ctl.MethodSubmit {
				submits++
			}
		}
		assert.Equal(t, 1, submits)

		humanTurn(parent, "01B3", "01B2", "finish it", "01B4", "whole answer")
		waitChainState(t, m2, ch.ID, ChainDone)
		lines := childSubmits(child)
		require.Len(t, lines, 1)
		assert.Contains(t, lines[0], "whole answer")
		assert.NotContains(t, lines[0], "half an answer")
	})

	t.Run("persisted_mark_resumes_the_final", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		store := newMemStore()
		parent := chainPersistStub(t, home, "01PARENTSESSION00000A", "parent.jsonl",
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "old answer"))
		child := chainPersistStub(t, home, "01CHILDSESSION00000B", "child.jsonl")

		m1 := startChainFleetAt(t, chainFleetConfig{store: store, grace: 250 * time.Millisecond}, home)
		waitForState(t, m1, parent.SessionID(), ChildOnline)
		parent.OnSubmit(func(p ctl.SubmitParams) {
			// the submit commits under its pending id, the answer follows, the
			// turn stays open so the mark binds while the pump still runs
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01B1", ParentID: "01A1", Type: string(session.TypeMessage),
				TS: 101, Data: mustJSON(session.MessageData{
					Message:  llm.Text(llm.RoleUser, p.Line),
					QueueIDs: []string{p.PendingID}}),
			}})
			parent.Broadcast(ctl.EventTurnStart, nil)
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01B2", ParentID: "01B1", Type: string(session.TypeMessage),
				TS: 102, Data: mustJSON(session.MessageData{
					Message: llm.Text(llm.RoleAssistant, "fresh answer")}),
			}})
		})

		ch, err := m1.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue", PendingID: "pd1"})
		require.NoError(t, err)
		require.Eventually(t, func() bool { return store.chainRow(ch.ID).Mark == "01B1" },
			3*time.Second, testPoll) // the bound entry persists with the state
		require.Equal(t, ChainFinal, store.chainRow(ch.ID).State)
		m1.Stop()

		// a restart resumes from the row's mark: no re-search, no re-submit
		parent.WriteTranscript(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "old answer"),
			finalPromptEntry(t, "01B1", "01A1", ch.ID, "summarize"),
			assistantEntry(t, "01B2", "01B1", "fresh answer"))
		m2 := startChainFleetAt(t, chainFleetConfig{store: store, grace: time.Second}, home)
		waitForState(t, m2, parent.SessionID(), ChildOnline)
		waitForState(t, m2, child.SessionID(), ChildOnline)
		waitChainState(t, m2, ch.ID, ChainDone)

		submits := 0
		for _, req := range parent.Received() {
			if req.Method == ctl.MethodSubmit {
				submits++
			}
		}
		assert.Equal(t, 1, submits) // the final prompt never runs twice
		lines := childSubmits(child)
		require.Len(t, lines, 1)
		assert.Contains(t, lines[0], "fresh answer")
	})

	t.Run("restored_waiting_resumes_a_landed_final_submit", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		store := newMemStore()
		parent := chainPersistStub(t, home, "01PARENTSESSION00000A", "parent.jsonl")
		child := chainPersistStub(t, home, "01CHILDSESSION00000B", "child.jsonl")

		m1 := startChainFleetAt(t, chainFleetConfig{store: store, grace: 250 * time.Millisecond}, home)
		waitForState(t, m1, parent.SessionID(), ChildOnline)
		parent.OnSubmit(func(p ctl.SubmitParams) {
			parent.Broadcast(ctl.EventTurnStart, nil)
		})

		ch, err := m1.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue", PendingID: "pd1"})
		require.NoError(t, err)
		waitChainState(t, m1, ch.ID, ChainFinal)
		parent.WriteTranscript(t,
			finalPromptEntry(t, "01B1", "", ch.ID, "summarize"),
			assistantEntry(t, "01B2", "01B1", "fresh answer"))
		m1.Stop()

		// replay a crash between the accepted submit and its state persist
		row := store.chainRow(ch.ID)
		row.State = ChainWaiting
		store.putChainRow(row)

		m2 := startChainFleetAt(t, chainFleetConfig{store: store, grace: 250 * time.Millisecond}, home)
		waitChainState(t, m2, ch.ID, ChainDone)

		// the landed final prompt never runs twice
		submits := 0
		for _, req := range parent.Received() {
			if req.Method == ctl.MethodSubmit {
				submits++
			}
		}
		assert.Equal(t, 1, submits)
		lines := childSubmits(child)
		require.Len(t, lines, 1)
		assert.Contains(t, lines[0], "fresh answer")
	})

	t.Run("restored_handoff_rebuilds_from_the_final_entry", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		store := newMemStore()
		parent := chainPersistStub(t, home, "01PARENTSESSION00000A", "parent.jsonl")
		child := chainPersistStub(t, home, "01CHILDSESSION00000B", "child.jsonl")

		m1 := startChainFleetAt(t, chainFleetConfig{store: store, grace: 250 * time.Millisecond}, home)
		waitForState(t, m1, parent.SessionID(), ChildOnline)
		parent.OnSubmit(func(p ctl.SubmitParams) {
			parent.Broadcast(ctl.EventTurnStart, nil)
		})

		ch, err := m1.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue", PendingID: "pd1"})
		require.NoError(t, err)
		waitChainState(t, m1, ch.ID, ChainFinal)
		parent.WriteTranscript(t,
			finalPromptEntry(t, "01B1", "", ch.ID, "summarize"),
			assistantEntry(t, "01B2", "01B1", "fresh answer"))
		m1.Stop()

		// replay the crash landing one state late: the recorded row still
		// says handoff, the rebuild rebinds to the final prompt's entry
		row := store.chainRow(ch.ID)
		row.State = ChainHandoff
		store.putChainRow(row)

		m2 := startChainFleetAt(t, chainFleetConfig{store: store, grace: 250 * time.Millisecond}, home)
		waitChainState(t, m2, ch.ID, ChainDone)

		lines := childSubmits(child)
		require.Len(t, lines, 1)
		assert.Contains(t, lines[0], "fresh answer")
	})

	t.Run("restored_delivering_closes_done_when_the_child_holds_the_line", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		store := newMemStore()
		parent := chainPersistStub(t, home, "01PARENTSESSION00000A", "parent.jsonl",
			assistantEntry(t, "01A1", "", "recorded answer"))
		child := chainPersistStub(t, home, "01CHILDSESSION00000B", "child.jsonl")

		m1 := startChainFleetAt(t, chainFleetConfig{store: store, grace: 250 * time.Millisecond}, home)
		waitForState(t, m1, parent.SessionID(), ChildOnline)
		waitForState(t, m1, child.SessionID(), ChildOnline)
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		ch, err := m1.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue", PendingID: "pd1"})
		require.NoError(t, err)
		waitChainState(t, m1, ch.ID, ChainDone)
		require.Len(t, childSubmits(child), 1)
		// the child's transcript now carries the delivered line under pd1
		child.WriteTranscript(t, queuedEntry(t, "01UC", "", "pd1", "delivered line"))
		m1.Stop()

		// replay a crash between the accepted delivery and its state persist
		row := store.chainRow(ch.ID)
		row.State = ChainDelivering
		store.putChainRow(row)

		m2 := startChainFleetAt(t, chainFleetConfig{store: store, grace: 250 * time.Millisecond}, home)
		waitChainState(t, m2, ch.ID, ChainDone)

		assert.Len(t, childSubmits(child), 1) // the landed line never repeats
	})

	t.Run("final_hands_off_without_parent", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		store := newMemStore()
		// the final turn ran and ended while the service was down, then the
		// parent left discovery: its recording still carries the answer
		writeSavedSession(t, home, "01PARENTSESSION00000A",
			finalPromptEntry(t, "01B1", "", "chn_gone", "summarize"),
			assistantEntry(t, "01B2", "01B1", "fresh answer"))
		now := time.Now().UnixMilli()
		store.putChainRow(Chain{
			ID: "chn_gone", ParentID: "01PARENTSESSION00000A", ChildID: "01CHILDSESSION00000B",
			FinalPrompt: "summarize", ChildPrompt: "continue", PendingID: "pd1",
			State: ChainFinal, Mark: "01B1", FinalAt: 100, CreatedAt: now, UpdatedAt: now,
		})

		// a long grace proves the recorded answer releases the chain without
		// waiting out adoption for a parent that already left
		m := startChainFleetAt(t, chainFleetConfig{store: store, grace: time.Hour}, home)
		child := chainStub(t, m, home, "01CHILDSESSION00000B")
		waitChainState(t, m, "chn_gone", ChainDone)

		lines := childSubmits(child)
		require.Len(t, lines, 1)
		assert.Contains(t, lines[0], "fresh answer")
	})

	t.Run("delivering_closes_done_without_child", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		store := newMemStore()
		// the delivery landed before the child left, so its recording closes
		// the chain instead of a missing actor failing it
		writeSavedSession(t, home, "01CHILDSESSION00000B",
			queuedEntry(t, "01UC", "", "pd1", "delivered line"))
		now := time.Now().UnixMilli()
		store.putChainRow(Chain{
			ID: "chn_gone", ParentID: "01PARENTSESSION00000A", ChildID: "01CHILDSESSION00000B",
			ChildPrompt: "continue", PendingID: "pd1", State: ChainDelivering,
			CreatedAt: now, UpdatedAt: now,
		})

		m := startChainFleetAt(t, chainFleetConfig{store: store, grace: time.Hour}, home)
		waitChainState(t, m, "chn_gone", ChainDone)
	})

	t.Run("bare_starts_without_parent", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		store := newMemStore()
		// the parent finished its own work and left: the bare child prompt
		// needs nothing from it, so the chain starts instead of failing
		writeSavedSession(t, home, "01PARENTSESSION00000A",
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		now := time.Now().UnixMilli()
		store.putChainRow(Chain{
			ID: "chn_gone", ParentID: "01PARENTSESSION00000A", ChildID: "01CHILDSESSION00000B",
			ChildPrompt: "continue", PendingID: "pd1", State: ChainWaiting,
			CreatedAt: now, UpdatedAt: now,
		})

		m := startChainFleetAt(t, chainFleetConfig{store: store, grace: 250 * time.Millisecond}, home)
		child := chainStub(t, m, home, "01CHILDSESSION00000B")
		waitChainState(t, m, "chn_gone", ChainDone)

		lines := childSubmits(child)
		require.Len(t, lines, 1)
		assert.Equal(t, "continue", lines[0])
	})

	t.Run("bare_without_recorded_work_fails", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		store := newMemStore()
		// a parent that never recorded a turn leaves the sequence without a
		// predecessor, so the bare chain still fails
		writeSavedSession(t, home, "01PARENTSESSION00000A")
		now := time.Now().UnixMilli()
		store.putChainRow(Chain{
			ID: "chn_gone", ParentID: "01PARENTSESSION00000A", ChildID: "01CHILDSESSION00000B",
			ChildPrompt: "continue", PendingID: "pd1", State: ChainWaiting,
			CreatedAt: now, UpdatedAt: now,
		})

		m := startChainFleetAt(t, chainFleetConfig{store: store, grace: 250 * time.Millisecond}, home)
		failed := waitChainState(t, m, "chn_gone", ChainFailed)
		assert.Equal(t, "parent exited", failed.Reason)
	})
}

func TestChainPolicies(t *testing.T) {
	t.Parallel()
	t.Run("tool_barrier_holds_the_handoff", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "old answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		// the final prompt's turn pauses unfinished behind an open tool
		// barrier: the turn ends, the dialog stays open on its human
		parent.OnSubmit(func(p ctl.SubmitParams) {
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: "01U2", ParentID: "01A1", Type: string(session.TypeMessage), TS: 101,
				Data: mustJSON(session.MessageData{
					Message:  llm.Text(llm.RoleUser, p.Line),
					QueueIDs: []string{p.PendingID}}),
			}})
			parent.Broadcast(ctl.EventTurnStart, nil)
			parent.Broadcast(ctl.EventInteractionPending, ctl.InteractionPendingData{
				ID: 5, Kind: "confirm", Prompt: "allow the write?"})
			parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "tool_use"})
		})

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{FinalPrompt: "wrap up", ChildPrompt: "continue"})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainFinal)

		// the paused turn's open barrier is active: the child never starts
		// while the parent waits on its human, the age bound is the backstop
		require.Never(t, func() bool { return len(childSubmits(child)) > 0 },
			10*chainWindow, chainTickEvery)

		// the barrier settles, the turn completes with its own response
		parent.Broadcast(ctl.EventInteractionSettled, ctl.InteractionSettledData{ID: 5, Kind: "confirm"})
		parent.Broadcast(ctl.EventTurnStart, nil)
		parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
			ID: "01A2", ParentID: "01U2", Type: string(session.TypeMessage), TS: 102,
			Data: mustJSON(session.MessageData{
				Message: llm.Text(llm.RoleAssistant, "after the barrier")}),
		}})
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})

		waitChainState(t, m, ch.ID, ChainDone)
		lines := childSubmits(child)
		require.Len(t, lines, 1)
		assert.Contains(t, lines[0], "after the barrier")
		assert.NotContains(t, lines[0], "old answer")
	})

	t.Run("held_seat_retries_indefinitely", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		parent := chainPersistStub(t, home, "01PARENTSESSION00000A", "parent.jsonl",
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainPersistStub(t, home, "01CHILDSESSION00000B", "child.jsonl")
		m := startChainFleetAt(t, chainFleetConfig{store: newMemStore()}, home)
		waitForState(t, m, parent.SessionID(), ChildOnline)
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})

		// a held seat refuses every delivery attempt, the chain retries forever
		child.Refuse(ctl.MethodSubmit, ctl.CodeSeatHeld, "seat held by a human")
		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)

		// the refusal retries within the quiet gate, never fails on its own
		require.Never(t, func() bool { return chainStateOf(t, m, ch.ID) == ChainFailed },
			20*chainWindow, chainTickEvery)
		require.Eventually(t, func() bool {
			submits := 0
			for _, req := range child.Received() {
				if req.Method == ctl.MethodSubmit {
					submits++
				}
			}
			return submits >= 2
		}, time.Second, chainTickEvery)
	})

	t.Run("missing_child_fails_after_the_adoption_grace", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		store := newMemStore()
		parent := chainPersistStub(t, home, "01PARENTSESSION00000A", "parent.jsonl",
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainPersistStub(t, home, "01CHILDSESSION00000B", "child.jsonl")

		m1 := startChainFleetAt(t, chainFleetConfig{store: store, grace: 150 * time.Millisecond}, home)
		waitForState(t, m1, parent.SessionID(), ChildOnline)
		waitForState(t, m1, child.SessionID(), ChildOnline)
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		parent.Broadcast(ctl.EventTurnStart, nil)
		waitForRunning(t, m1, parent, true)
		ch, err := m1.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)
		m1.Stop()

		// the child never comes back after the restart
		child.RemoveRegistry()
		m2 := startChainFleetAt(t, chainFleetConfig{store: store, grace: 150 * time.Millisecond}, home)
		waitForState(t, m2, parent.SessionID(), ChildOnline)
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})

		// the grace window holds the failure first, an exit reads after it
		require.Never(t, func() bool { return chainStateOf(t, m2, ch.ID) == ChainFailed },
			50*time.Millisecond, chainTickEvery)
		failed := waitChainState(t, m2, ch.ID, ChainFailed)
		assert.Equal(t, "child exited", failed.Reason)
	})

	t.Run("broken_upstream_row_fails_the_tail_on_restore", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		store := newMemStore()
		parent := chainPersistStub(t, home, "01PARENTSESSION00000A", "parent.jsonl")
		mid := chainPersistStub(t, home, "01CHILDSESSION00000B", "mid.jsonl")
		third := chainPersistStub(t, home, "01THIRDSESSION000000C", "third.jsonl")

		// replay a crash between the two row persists: the upstream link's
		// failure row landed, the cascade's tail row never did
		now := time.Now().UnixMilli()
		store.putChainRow(Chain{ID: "chn_dead0001", ParentID: parent.SessionID(),
			ChildID: mid.SessionID(), ChildPrompt: "continue", PendingID: "pd1",
			State: ChainFailed, Reason: "child exited", CreatedAt: now - 5000, UpdatedAt: now - 10})
		store.putChainRow(Chain{ID: "chn_tail0002", ParentID: mid.SessionID(),
			ChildID: third.SessionID(), ChildPrompt: "pick it up", PendingID: "pd2",
			State: ChainWaiting, CreatedAt: now - 4000, UpdatedAt: now - 10})

		m := startChainFleetAt(t, chainFleetConfig{store: store, grace: time.Hour}, home)
		waitForState(t, m, parent.SessionID(), ChildOnline)
		waitForState(t, m, mid.SessionID(), ChildOnline)
		waitForState(t, m, third.SessionID(), ChildOnline)

		// the tail reconciles against the broken upstream row instead of
		// re-arming and firing on the idle mid session
		broken := waitChainState(t, m, "chn_tail0002", ChainFailed)
		assert.Equal(t, "upstream child exited", broken.Reason)
		assert.Equal(t, ChainFailed, store.chainRow("chn_tail0002").State)
		require.Never(t, func() bool { return len(childSubmits(third)) > 0 },
			5*chainWindow, chainTickEvery)
	})
}

// submitParams reads every submit request a stub served with full params.
func submitParams(f *fleettest.Stub) []ctl.SubmitParams {
	var out []ctl.SubmitParams
	for _, req := range f.Received() {
		if req.Method != ctl.MethodSubmit {
			continue
		}
		var p ctl.SubmitParams
		if json.Unmarshal(req.Params, &p) == nil {
			out = append(out, p)
		}
	}
	return out
}

// writeSavedSession records one transcript through ajent's own session store
// under the isolated home, so savedKnown and SavedEntries find it.
func writeSavedSession(t *testing.T, home, sessionID string, entries ...session.Entry) {
	t.Helper()
	// the test's own home: an unpinned env would leak into the real one
	store := session.StoreAt(filepath.Join(home, "sessions"))
	dir, err := store.Dir(t.TempDir())
	require.NoError(t, err)
	var buf []byte
	// the header leads the file, so the recorded tip resolves to the
	// transcript's tail, never the header itself
	hdr := session.Entry{ID: sessionID, Type: session.TypeSession,
		TS: 1, Data: mustJSON(session.SessionData{Version: session.Version()})}
	for _, e := range append([]session.Entry{hdr}, entries...) {
		line, err := json.Marshal(e)
		require.NoError(t, err)
		buf = append(buf, line...)
		buf = append(buf, '\n')
	}
	require.NoError(t, os.WriteFile(filepath.Join(dir, "saved.jsonl"), buf, 0o600))
}

func TestChainStopWithRestoredPump(t *testing.T) {
	t.Parallel()
	// production starts the fleet on a context nothing ever cancels, so a
	// restored chain pump must ride the manager context and wind down on Stop
	home := testutil.IsolateDir(t)
	store := newMemStore()
	parent := chainPersistStub(t, home, "01PARENTSESSION00000A", "parent.jsonl",
		prompt(t, "01U1", "", "first question"))
	child := chainPersistStub(t, home, "01CHILDSESSION00000B", "child.jsonl")

	mk := func() *Manager {
		return New(Options{
			Log: testLogger(), Discover: discoverAt(home), PollInterval: testPoll,
			BackoffBase: testBackoff, BackoffMax: testBackoffHi,
			ParkIdleWindow: chainWindow,
			ChainPoll:      chainTickEvery, Store: store, ChainGrace: time.Hour,
		})
	}
	m1 := mk()
	m1.Start(t.Context())
	waitForState(t, m1, parent.SessionID(), ChildOnline)
	waitForState(t, m1, child.SessionID(), ChildOnline)
	parent.Broadcast(ctl.EventTurnStart, nil) // hold the chain in waiting
	waitForRunning(t, m1, parent, true)
	_, err := m1.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
		ChainParams{ChildPrompt: "continue"})
	require.NoError(t, err)
	m1.Stop()

	// the parent stays mid-turn across the restart, so the restored pump ticks
	parent.SetSnapshot(ctl.State{
		Session: ctl.Session{ID: parent.SessionID()}, Running: true})
	m2 := mk()
	m2.Start(t.Context()) // like pkg/app: never canceled
	waitForState(t, m2, parent.SessionID(), ChildOnline)

	stopped := make(chan struct{})
	go func() {
		m2.Stop()
		close(stopped)
	}()
	select {
	case <-stopped:
	case <-time.After(3 * time.Second):
		t.Fatal("Stop hung: the restored chain pump outlives the manager")
	}
}

func TestChainStopParentAcrossRestart(t *testing.T) {
	t.Parallel()
	t.Run("restored_stop_fires_without_siblings", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		store := newMemStore()
		parent := chainPersistStub(t, home, "01PARENTSESSION00000A", "parent.jsonl",
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainPersistStub(t, home, "01CHILDSESSION00000B", "child.jsonl")
		parent.OnSubmit(func(p ctl.SubmitParams) {
			if p.Line == stopLine {
				parent.Exit("stopped")
			}
		})

		// a delivered stop-parent whose record never settled, exactly what a
		// restart in the middle of the paced stop leaves behind
		now := time.Now().UnixMilli()
		store.putChainRow(Chain{
			ID: "chn_delivered", ParentID: parent.SessionID(), ChildID: child.SessionID(),
			ChildPrompt: "continue", StopParent: true, PendingID: "pd1",
			State: ChainDone, CreatedAt: now, UpdatedAt: now,
		})

		m := startChainFleetAt(t, chainFleetConfig{store: store, grace: 250 * time.Millisecond}, home)
		waitForState(t, m, parent.SessionID(), ChildOnline)

		// the restored record owes adoption its grace, then the stop lands
		waitForState(t, m, parent.SessionID(), ChildExited)
	})

	t.Run("delivered_stop_survives_the_restart", func(t *testing.T) {
		t.Parallel()
		home := testutil.IsolateDir(t)
		store := newMemStore()
		parent := chainPersistStub(t, home, "01PARENTSESSION00000A", "parent.jsonl",
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "old answer"))
		seq := 0
		parent.OnSubmit(func(p ctl.SubmitParams) {
			if p.Line == stopLine {
				parent.Exit("stopped")
				return
			}
			seq++
			uid := fmt.Sprintf("01U%d", 10+seq)
			parent.Broadcast(ctl.EventTurnStart, nil)
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: uid, Type: string(session.TypeMessage),
				TS: 101, Data: mustJSON(session.MessageData{
					Message:  llm.Text(llm.RoleUser, p.Line),
					QueueIDs: []string{p.PendingID}}),
			}})
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: fmt.Sprintf("01A%d", 10+seq), ParentID: uid,
				Type: string(session.TypeMessage), TS: 102,
				Data: mustJSON(session.MessageData{
					Message: llm.Text(llm.RoleAssistant, "answer for "+p.Line)}),
			}})
			parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		})
		childA := chainPersistStub(t, home, "01CHILDSESSION00000B", "childa.jsonl")
		childB := chainPersistStub(t, home, "01THIRDSESSION000000C", "childb.jsonl")
		childB.Broadcast(ctl.EventTurnStart, nil) // hold the sibling's delivery

		// the park window paces the restored stop's retries: wide enough that the
		// budget outlives a starved stub releasing the seat under -cpu=1 stress
		m1 := startChainFleetAt(t, chainFleetConfig{store: store,
			grace: 250 * time.Millisecond, parkIdle: 250 * time.Millisecond}, home)
		waitForState(t, m1, parent.SessionID(), ChildOnline)
		waitForState(t, m1, childA.SessionID(), ChildOnline)
		waitForState(t, m1, childB.SessionID(), ChildOnline)

		chA, err := m1.CreateChain(t.Context(), parent.SessionID(), childA.SessionID(),
			ChainParams{FinalPrompt: "first ask", ChildPrompt: "continue", StopParent: true})
		require.NoError(t, err)
		_, err = m1.CreateChain(t.Context(), parent.SessionID(), childB.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)

		// the first link lands with its stop deferred behind the live sibling,
		// then the service goes down before anything settles it
		waitChainState(t, m1, chA.ID, ChainDone)
		m1.Stop()

		m2 := startChainFleetAt(t, chainFleetConfig{store: store,
			grace: 250 * time.Millisecond, parkIdle: 250 * time.Millisecond}, home)
		waitForState(t, m2, parent.SessionID(), ChildOnline)
		waitForState(t, m2, childB.SessionID(), ChildOnline)

		// the restart re-armed both facts: the delivered stop and the sibling
		// still holding the parent. Landing the sibling frees the deferred stop.
		childB.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		waitForState(t, m2, parent.SessionID(), ChildExited)
	})
}

func TestChainFinalPromptGate(t *testing.T) {
	t.Parallel()
	m, parent, home := newChainFleet(t,
		prompt(t, "01U1", "", "first question"),
		assistantEntry(t, "01A1", "01U1", "recorded answer"))
	parent.Broadcast(ctl.EventTurnStart, nil)
	waitForRunning(t, m, parent, true)
	child := chainStub(t, m, home, "01CHILDSESSION00000B")

	// a held parent holds the final prompt itself, not just the handoff
	ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
		ChainParams{FinalPrompt: "wrap up", ChildPrompt: "continue"})
	require.NoError(t, err)
	require.Never(t, func() bool { return len(submitParams(parent)) > 0 },
		3*chainWindow, chainTickEvery)
	assert.Equal(t, ChainWaiting, chainStateOf(t, m, ch.ID))

	parent.OnSubmit(func(p ctl.SubmitParams) {
		parent.Broadcast(ctl.EventTurnStart, nil)
		parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
			ID: "01U2", ParentID: "01A1", Type: string(session.TypeMessage), TS: 101,
			Data: mustJSON(session.MessageData{
				Message: llm.Text(llm.RoleUser, p.Line), QueueIDs: []string{p.PendingID}}),
		}})
		parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
			ID: "01A2", ParentID: "01U2", Type: string(session.TypeMessage), TS: 102,
			Data: mustJSON(session.MessageData{
				Message: llm.Text(llm.RoleAssistant, "fresh answer")}),
		}})
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
	})
	parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
	waitChainState(t, m, ch.ID, ChainDone)

	// the wire carried the restart-recovery pending ids on both submits
	parentSubmits := submitParams(parent)
	require.Len(t, parentSubmits, 1)
	assert.Equal(t, "wrap up", parentSubmits[0].Line)
	assert.Equal(t, chainFinalPendingID(ch.ID, 1), parentSubmits[0].PendingID)
	childSubmits := submitParams(child)
	require.Len(t, childSubmits, 1)
	assert.Contains(t, childSubmits[0].Line, "fresh answer")
}

func TestChainFinalPendingID(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name    string
		attempt int
		want    string
	}{
		{"legacy_zero_reads_as_first", 0, "chain-chn_x"},
		{"first_attempt_keeps_bare_id", 1, "chain-chn_x"},
		{"second_attempt_appends_number", 2, "chain-chn_x-2"},
		{"later_attempt_appends_number", 11, "chain-chn_x-11"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			assert.Equal(t, tt.want, chainFinalPendingID("chn_x", tt.attempt))
		})
	}
}

func TestRewindFinalLocked(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name     string
		attempt  int
		wantNext int
	}{
		{"legacy_zero_skips_bare_id", 0, 2},
		{"first_attempt_becomes_two", 1, 2},
		{"later_attempt_increments", 4, 5},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			run := &chainRun{ch: Chain{
				ID: "chn_x", State: ChainFinal, Mark: "01M", FinalAt: 5, Reason: "old",
				Composed: "the line", FinalAttempt: tt.attempt,
			}, composed: "the line", prepared: "prepared"}
			rewindFinalLocked(run, "answer lost")
			assert.Equal(t, ChainWaiting, run.ch.State)
			assert.Empty(t, run.ch.Mark)
			assert.Zero(t, run.ch.FinalAt)
			assert.Equal(t, tt.wantNext, run.ch.FinalAttempt)
			assert.Empty(t, run.ch.Composed)
			assert.Equal(t, "answer lost", run.ch.Reason)
			assert.Empty(t, run.composed)
			assert.Empty(t, run.prepared)
		})
	}
}

func TestChainDeliveringGates(t *testing.T) {
	t.Parallel()
	t.Run("sibling_activity_never_holds_the_delivery", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")
		// a sibling mid-turn shares the parent's provider, but chains gate on
		// their own endpoints only: the delivery proceeds while the sibling
		// keeps working, unlike the park queue's provider-wide gate
		sibling := chainStub(t, m, home, "01SIBLINGSESSION00000C")
		sibling.Broadcast(ctl.EventTurnStart, nil)
		waitForRunning(t, m, sibling, true)

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue", PendingID: "pd1"})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainDone)
		params := submitParams(child)
		require.Len(t, params, 1)
		assert.Equal(t, "pd1", params[0].PendingID)
		assert.Equal(t, "continue", params[0].Line)
		assert.True(t, m.liveStatus(sibling.SessionID()).Running)
	})

	t.Run("parallel_chains_deliver_independently", func(t *testing.T) {
		t.Parallel()
		// two chains sharing one provider deliver as soon as their own child
		// is free: session-based gates never serialize across chains
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "answer a"))
		other := chainStub(t, m, home, "01SIBLINGSESSION00000C",
			prompt(t, "02U1", "", "question b"),
			assistantEntry(t, "02A1", "02U1", "answer b"))
		other.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		childA := chainStub(t, m, home, "01CHILDSESSION00000B")
		childB := chainStub(t, m, home, "01THIRDSESSION000000C")

		chA, err := m.CreateChain(t.Context(), parent.SessionID(), childA.SessionID(),
			ChainParams{ChildPrompt: "go a"})
		require.NoError(t, err)
		chB, err := m.CreateChain(t.Context(), other.SessionID(), childB.SessionID(),
			ChainParams{ChildPrompt: "go b"})
		require.NoError(t, err)
		waitChainState(t, m, chA.ID, ChainDone)
		waitChainState(t, m, chB.ID, ChainDone)
		require.Len(t, submitParams(childA), 1)
		require.Len(t, submitParams(childB), 1)
	})
}

// parentSubmitLines reads every line submitted to the parent stub in order.
func parentSubmitLines(f *fleettest.Stub) []string {
	var lines []string
	for _, req := range f.Received() {
		if req.Method != ctl.MethodSubmit {
			continue
		}
		var p ctl.SubmitParams
		if json.Unmarshal(req.Params, &p) == nil && p.Line != "" {
			lines = append(lines, p.Line)
		}
	}
	return lines
}

func TestChainSiblingSerialization(t *testing.T) {
	t.Parallel()
	// two chains sharing one parent run their final prompts one turn at a
	// time, so answers never cross between them
	m, parent, home := newChainFleet(t)
	mid := chainStub(t, m, home, "01CHILDSESSION00000B")
	other := chainStub(t, m, home, "01THIRDSESSION000000C")

	seq := 0
	parent.OnSubmit(func(p ctl.SubmitParams) {
		seq++
		uid := fmt.Sprintf("01U%d", 10+seq)
		aid := fmt.Sprintf("01A%d", 10+seq)
		parent.Broadcast(ctl.EventTurnStart, nil)
		parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
			ID: uid, Type: string(session.TypeMessage),
			TS: 101, Data: mustJSON(session.MessageData{
				Message:  llm.Text(llm.RoleUser, p.Line),
				QueueIDs: []string{p.PendingID}}),
		}})
		parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
			ID: aid, ParentID: uid, Type: string(session.TypeMessage), TS: 102,
			Data: mustJSON(session.MessageData{
				Message: llm.Text(llm.RoleAssistant, "answer for "+p.Line)}),
		}})
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
	})

	first, err := m.CreateChain(t.Context(), parent.SessionID(), mid.SessionID(),
		ChainParams{FinalPrompt: "first ask", ChildPrompt: "go"})
	require.NoError(t, err)
	second, err := m.CreateChain(t.Context(), parent.SessionID(), other.SessionID(),
		ChainParams{FinalPrompt: "second ask", ChildPrompt: "go"})
	require.NoError(t, err)

	// the younger chain holds while the older one drives the parent, then
	// both land with their own answers in their own order
	waitChainState(t, m, first.ID, ChainDone)
	waitChainState(t, m, second.ID, ChainDone)

	assert.Equal(t, []string{"first ask", "second ask"}, parentSubmitLines(parent))
	midLines := childSubmits(mid)
	require.Len(t, midLines, 1)
	assert.Contains(t, midLines[0], "answer for first ask")
	lines := childSubmits(other)
	require.Len(t, lines, 1)
	assert.Contains(t, lines[0], "answer for second ask")
	assert.NotContains(t, lines[0], "answer for first ask")
}

func TestChainParentExitHandsOffFromTranscript(t *testing.T) {
	t.Parallel()
	m, parent, home := newChainFleet(t,
		prompt(t, "01U1", "", "first question"),
		assistantEntry(t, "01A1", "01U1", "old answer"))
	child := chainStub(t, m, home, "01CHILDSESSION00000B")

	parent.OnSubmit(func(p ctl.SubmitParams) {
		parent.Broadcast(ctl.EventTurnStart, nil) // the turn never ends live
	})
	ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
		ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
	require.NoError(t, err)
	waitChainState(t, m, ch.ID, ChainFinal)

	// ajent recorded the session before the instance left: the final exchange
	// lands there under the chain's pending id
	writeSavedSession(t, home, parent.SessionID(),
		prompt(t, "01U1", "", "first question"),
		assistantEntry(t, "01A1", "01U1", "old answer"),
		finalPromptEntry(t, "01B1", "01A1", ch.ID, "summarize"),
		assistantEntry(t, "01B2", "01B1", "recorded after exit"))

	// the parent instance leaves discovery while its turn runs
	parent.RemoveRegistry()
	require.Eventually(t, func() bool { return m.route(parent.SessionID()) == nil },
		2*time.Second, testPoll)

	waitChainState(t, m, ch.ID, ChainDone)
	lines := childSubmits(child)
	require.Len(t, lines, 1)
	assert.Contains(t, lines[0], "recorded after exit")
	assert.NotContains(t, lines[0], "old answer")
}

func TestChainUpdateInFinalKeepsProgress(t *testing.T) {
	t.Parallel()
	m, parent, home := newChainFleet(t,
		prompt(t, "01U1", "", "first question"),
		assistantEntry(t, "01A1", "01U1", "old answer"))
	child := chainStub(t, m, home, "01CHILDSESSION00000B")

	parent.OnSubmit(func(p ctl.SubmitParams) {
		parent.Broadcast(ctl.EventTurnStart, nil) // hold the final turn open
	})
	ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
		ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
	require.NoError(t, err)
	waitChainState(t, m, ch.ID, ChainFinal)

	// the final prompt already runs: changing it refuses, the child prompt
	// still edits
	_, err = m.UpdateChain(t.Context(), ch.ID,
		ChainParams{FinalPrompt: "different final", ChildPrompt: "edited prompt"})
	require.ErrorIs(t, err, ErrChainEditing)
	_, err = m.UpdateChain(t.Context(), ch.ID,
		ChainParams{FinalPrompt: "summarize", ChildPrompt: "edited prompt"})
	require.NoError(t, err)
	assert.Equal(t, ChainFinal, chainStateOf(t, m, ch.ID))
	require.Never(t, func() bool { return len(submitParams(parent)) > 1 },
		3*chainWindow, chainTickEvery)

	// the landed turn ends, its response still hands off
	parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
		ID: "01U2", ParentID: "01A1", Type: string(session.TypeMessage), TS: 101,
		Data: mustJSON(session.MessageData{
			Message:  llm.Text(llm.RoleUser, "summarize"),
			QueueIDs: []string{chainFinalPendingID(ch.ID, 1)}}),
	}})
	parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
		ID: "01A2", ParentID: "01U2", Type: string(session.TypeMessage), TS: 102,
		Data: mustJSON(session.MessageData{
			Message: llm.Text(llm.RoleAssistant, "first answer")}),
	}})
	parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})

	waitChainState(t, m, ch.ID, ChainDone)
	require.Len(t, submitParams(parent), 1) // the edited final prompt never ran
	lines := childSubmits(child)
	require.Len(t, lines, 1)
	assert.Contains(t, lines[0], "first answer")
	assert.True(t, strings.HasSuffix(lines[0], "\n\nedited prompt"))
}

func TestChainHardRefusalFails(t *testing.T) {
	t.Parallel()
	m, parent, home := newChainFleet(t,
		prompt(t, "01U1", "", "first question"),
		assistantEntry(t, "01A1", "01U1", "recorded answer"))
	child := chainStub(t, m, home, "01CHILDSESSION00000B")
	child.Refuse(ctl.MethodSubmit, ctl.CodeBadRequest, "prompt is malformed")

	_, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
		ChainParams{ChildPrompt: "continue"})
	require.NoError(t, err)
	var failed Chain
	require.Eventually(t, func() bool {
		for _, ch := range m.ChainList() {
			if ch.State == ChainFailed {
				failed = ch
				return true
			}
		}
		return false
	}, 2*time.Second, testPoll)
	assert.Equal(t, "prompt is malformed", failed.Reason)
}

// TestChainStopPolicy pins stop integration: a stopped endpoint never hands
// off or receives, its stacked tail breaks with it, a stopped leaf cancels its
// inbound link quietly while neighbors re-arm, and a refused stop leaves the
// chain exactly as it stood.
func TestChainStopPolicy(t *testing.T) {
	t.Parallel()
	t.Run("stopped_parent_never_delivers", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		parent.Broadcast(ctl.EventTurnStart, nil)
		waitForRunning(t, m, parent, true)
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)
		parent.OnSubmit(func(p ctl.SubmitParams) {
			if p.Line == stopLine {
				parent.Exit("stopped")
			}
		})

		require.NoError(t, m.StopSession(t.Context(), parent.SessionID()))
		failed := chainStateOf(t, m, ch.ID)
		assert.Equal(t, ChainFailed, failed)
		broken, ok := m.Chain(ch.ID)
		require.True(t, ok)
		assert.Equal(t, "parent stopped", broken.Reason)
		assert.Empty(t, childSubmits(child))
	})

	t.Run("stopped_mid_breaks_the_tail", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		parent.Broadcast(ctl.EventTurnStart, nil)
		waitForRunning(t, m, parent, true)
		mid := chainStub(t, m, home, "01CHILDSESSION00000B")
		third := chainStub(t, m, home, "01THIRDSESSION000000C")

		first, err := m.CreateChain(t.Context(), parent.SessionID(), mid.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)
		second, err := m.CreateChain(t.Context(), mid.SessionID(), third.SessionID(),
			ChainParams{ChildPrompt: "pick it up"})
		require.NoError(t, err)
		mid.OnSubmit(func(p ctl.SubmitParams) {
			if p.Line == stopLine {
				mid.Exit("stopped")
			}
		})

		require.NoError(t, m.StopSession(t.Context(), mid.SessionID()))
		broken, ok := m.Chain(first.ID)
		require.True(t, ok)
		assert.Equal(t, ChainFailed, broken.State)
		assert.Equal(t, "child stopped", broken.Reason)
		tail, ok := m.Chain(second.ID)
		require.True(t, ok)
		assert.Equal(t, ChainFailed, tail.State)
		assert.Equal(t, "upstream child stopped", tail.Reason)
		assert.Empty(t, childSubmits(third))
	})

	t.Run("stopped_leaf_lands_canceled", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		parent.Broadcast(ctl.EventTurnStart, nil) // hold the delivery
		waitForRunning(t, m, parent, true)
		child := chainStub(t, m, home, "01CHILDSESSION00000B")
		child.OnSubmit(func(p ctl.SubmitParams) {
			if p.Line == stopLine {
				child.Exit("stopped")
			}
		})

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)

		require.NoError(t, m.StopSession(t.Context(), child.SessionID()))
		landed, ok := m.Chain(ch.ID)
		require.True(t, ok)
		assert.Equal(t, ChainCanceled, landed.State)
		assert.Empty(t, landed.Reason)
		// a quiet landing never reads as a failure in the digest
		assert.Empty(t, m.chainFolds())
	})

	t.Run("stopped_leaf_spares_the_sibling", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		parent.Broadcast(ctl.EventTurnStart, nil) // hold both deliveries
		waitForRunning(t, m, parent, true)
		leaf := chainStub(t, m, home, "01CHILDSESSION00000B")
		leaf.OnSubmit(func(p ctl.SubmitParams) {
			if p.Line == stopLine {
				leaf.Exit("stopped")
			}
		})
		other := chainStub(t, m, home, "01THIRDSESSION000000C")

		first, err := m.CreateChain(t.Context(), parent.SessionID(), leaf.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)
		second, err := m.CreateChain(t.Context(), parent.SessionID(), other.SessionID(),
			ChainParams{ChildPrompt: "pick it up"})
		require.NoError(t, err)

		// the sibling shares only the parent: its pause was for the race window,
		// so the confirmed stop re-arms it untouched
		require.NoError(t, m.StopSession(t.Context(), leaf.SessionID()))
		canceled, ok := m.Chain(first.ID)
		require.True(t, ok)
		assert.Equal(t, ChainCanceled, canceled.State)
		sibling, ok := m.Chain(second.ID)
		require.True(t, ok)
		assert.Equal(t, ChainWaiting, sibling.State)

		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		waitChainState(t, m, second.ID, ChainDone)
		require.Len(t, childSubmits(other), 1)
	})

	t.Run("refused_stop_leaves_the_chain_armed", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t)
		parent.Broadcast(ctl.EventTurnStart, nil)
		waitForRunning(t, m, parent, true)
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)
		parent.Refuse(ctl.MethodSubmit, ctl.CodeSeatHeld, "seat held by a human")

		err = m.StopSession(t.Context(), parent.SessionID())
		require.Error(t, err)
		assert.Equal(t, ChainWaiting, chainStateOf(t, m, ch.ID))

		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		waitChainState(t, m, ch.ID, ChainDone)
		require.Len(t, childSubmits(child), 1)
	})
}

// stopAttempts counts one stub's /exit submit requests, refused ones included:
// the retry bound and the seat policy both surface as attempt counts.
func stopAttempts(f *fleettest.Stub) int {
	n := 0
	for _, req := range f.Received() {
		if req.Method != ctl.MethodSubmit {
			continue
		}
		var p ctl.SubmitParams
		if json.Unmarshal(req.Params, &p) == nil && p.Line == stopLine {
			n++
		}
	}
	return n
}

func TestChainStopParentAfterDelivery(t *testing.T) {
	t.Parallel()
	t.Run("stops_the_parent_once_delivered", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		parent.OnSubmit(func(p ctl.SubmitParams) {
			if p.Line == stopLine {
				parent.Exit("stopped")
			}
		})
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue", StopParent: true})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainDone)
		require.Len(t, childSubmits(child), 1)

		// the child line landed, the parent ends right behind it
		waitForState(t, m, parent.SessionID(), ChildExited)
	})

	t.Run("waits_out_sibling_chains", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "old answer"))
		seq := 0
		parent.OnSubmit(func(p ctl.SubmitParams) {
			if p.Line == stopLine {
				parent.Exit("stopped")
				return
			}
			seq++
			uid := fmt.Sprintf("01U%d", 10+seq)
			parent.Broadcast(ctl.EventTurnStart, nil)
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: uid, Type: string(session.TypeMessage),
				TS: 101, Data: mustJSON(session.MessageData{
					Message:  llm.Text(llm.RoleUser, p.Line),
					QueueIDs: []string{p.PendingID}}),
			}})
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: fmt.Sprintf("01A%d", 10+seq), ParentID: uid,
				Type: string(session.TypeMessage), TS: 102,
				Data: mustJSON(session.MessageData{
					Message: llm.Text(llm.RoleAssistant, "answer for "+p.Line)}),
			}})
			parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		})
		childA := chainStub(t, m, home, "01CHILDSESSION00000B")
		childB := chainStub(t, m, home, "01THIRDSESSION000000C")
		childB.Broadcast(ctl.EventTurnStart, nil) // hold the sibling's delivery
		waitForRunning(t, m, childB, true)

		chA, err := m.CreateChain(t.Context(), parent.SessionID(), childA.SessionID(),
			ChainParams{FinalPrompt: "first ask", ChildPrompt: "continue", StopParent: true})
		require.NoError(t, err)
		chB, err := m.CreateChain(t.Context(), parent.SessionID(), childB.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)

		// the first link lands, but a sibling chain still feeds from the parent:
		// the stop waits so both chains run normally
		waitChainState(t, m, chA.ID, ChainDone)
		require.Len(t, childSubmits(childA), 1)
		require.Never(t, func() bool {
			for _, s := range m.Sessions() {
				if s.SessionID == parent.SessionID() && s.State == ChildExited {
					return true
				}
			}
			return false
		}, 5*chainWindow, chainTickEvery)

		childB.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		waitChainState(t, m, chB.ID, ChainDone)
		require.Len(t, childSubmits(childB), 1)

		// the last sibling landed, the parent ends behind it
		waitForState(t, m, parent.SessionID(), ChildExited)
	})

	t.Run("canceled_sibling_releases_the_stop", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "old answer"))
		seq := 0
		parent.OnSubmit(func(p ctl.SubmitParams) {
			if p.Line == stopLine {
				parent.Exit("stopped")
				return
			}
			seq++
			uid := fmt.Sprintf("01U%d", 10+seq)
			parent.Broadcast(ctl.EventTurnStart, nil)
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: uid, Type: string(session.TypeMessage),
				TS: 101, Data: mustJSON(session.MessageData{
					Message:  llm.Text(llm.RoleUser, p.Line),
					QueueIDs: []string{p.PendingID}}),
			}})
			parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
				ID: fmt.Sprintf("01A%d", 10+seq), ParentID: uid,
				Type: string(session.TypeMessage), TS: 102,
				Data: mustJSON(session.MessageData{
					Message: llm.Text(llm.RoleAssistant, "answer for "+p.Line)}),
			}})
			parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		})
		childA := chainStub(t, m, home, "01CHILDSESSION00000B")
		childB := chainStub(t, m, home, "01THIRDSESSION000000C")
		childB.Broadcast(ctl.EventTurnStart, nil) // hold the sibling's delivery
		waitForRunning(t, m, childB, true)

		chA, err := m.CreateChain(t.Context(), parent.SessionID(), childA.SessionID(),
			ChainParams{FinalPrompt: "only ask", ChildPrompt: "continue", StopParent: true})
		require.NoError(t, err)
		chB, err := m.CreateChain(t.Context(), parent.SessionID(), childB.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)

		waitChainState(t, m, chA.ID, ChainDone)
		require.Len(t, childSubmits(childA), 1)
		require.Never(t, func() bool {
			for _, s := range m.Sessions() {
				if s.SessionID == parent.SessionID() && s.State == ChildExited {
					return true
				}
			}
			return false
		}, 5*chainWindow, chainTickEvery)

		// however the last sibling ends, its landing frees the deferred stop
		require.NoError(t, m.CancelChain(t.Context(), chB.ID))
		waitChainState(t, m, chB.ID, ChainCanceled)
		waitForState(t, m, parent.SessionID(), ChildExited)
	})

	t.Run("broken_upstream_link_releases_the_stop", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "old answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B",
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "old answer"))
		child.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"}) // a review point
		deep := chainStub(t, m, home, "01THIRDSESSION000000C")
		tail := chainStub(t, m, home, "01FOURTHSESSION00000D")
		child.OnSubmit(func(p ctl.SubmitParams) {
			if p.Line == stopLine {
				child.Exit("stopped")
			}
		})
		tail.Broadcast(ctl.EventTurnStart, nil) // holds the child's tail link
		waitForRunning(t, m, tail, true)

		// the child delivers one stop-parent link while a sibling link from it
		// still waits, so the stop defers
		_, err := m.CreateChain(t.Context(), child.SessionID(), tail.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)
		chStop, err := m.CreateChain(t.Context(), child.SessionID(), deep.SessionID(),
			ChainParams{ChildPrompt: "continue", StopParent: true})
		require.NoError(t, err)
		waitChainState(t, m, chStop.ID, ChainDone)

		// a busy parent holds the inbound link open until it is canceled
		parent.Broadcast(ctl.EventTurnStart, nil)
		waitForRunning(t, m, parent, true)
		chIn, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)

		// the inbound link's cancel cascades onto the waiting sibling: that
		// flip is what frees the deferred stop, the same as a landing
		require.NoError(t, m.CancelChain(t.Context(), chIn.ID))
		waitChainState(t, m, chIn.ID, ChainCanceled)
		waitForState(t, m, child.SessionID(), ChildExited)
	})

	t.Run("retries_a_transient_refusal", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		// a dialog holding input or a full queue refuses the stop twice, then clears
		parent.RefuseTimes(ctl.MethodSubmit, ctl.CodeBusy, "prompt queue full", 2)
		exits := 0
		parent.OnSubmit(func(p ctl.SubmitParams) {
			if p.Line != stopLine {
				return
			}
			exits++ // refused attempts land here too, only the third may end it
			if exits >= 3 {
				parent.Exit("stopped")
			}
		})
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue", StopParent: true})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainDone)

		// the paced retries outlive the refusal window and still end the parent
		waitForState(t, m, parent.SessionID(), ChildExited)
		assert.GreaterOrEqual(t, exits, 3)
	})

	t.Run("gives_up_after_the_retry_bound", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		parent.Refuse(ctl.MethodSubmit, ctl.CodeBusy, "prompt queue full")
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue", StopParent: true})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainDone)

		// every attempt runs, then the bound ends them and the parent stays up
		require.Eventually(t, func() bool {
			return stopAttempts(parent) >= chainStopAttempts
		}, 10*chainWindow, chainTickEvery)
		attempts := stopAttempts(parent)
		require.Never(t, func() bool { return stopAttempts(parent) != attempts },
			5*chainWindow, chainTickEvery)
		require.Never(t, func() bool {
			for _, s := range m.Sessions() {
				if s.SessionID == parent.SessionID() && s.State == ChildExited {
					return true
				}
			}
			return false
		}, 5*chainWindow, chainTickEvery)
	})

	t.Run("refused_stop_keeps_the_delivery", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")
		parent.Refuse(ctl.MethodSubmit, ctl.CodeSeatHeld, "seat held by a human")

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue", StopParent: true})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainDone)
		require.Len(t, childSubmits(child), 1)

		// a held seat is never displaced: the stop only logs, the handoff stands
		require.Never(t, func() bool {
			for _, s := range m.Sessions() {
				if s.SessionID == parent.SessionID() && s.State == ChildExited {
					return true
				}
			}
			return false
		}, 3*chainWindow, chainTickEvery)
		// and the policy refusal is never retried: one attempt, no storm
		require.Never(t, func() bool { return stopAttempts(parent) != 1 },
			5*chainWindow, chainTickEvery)
	})

	t.Run("keeps_the_parent_without_the_option", func(t *testing.T) {
		t.Parallel()
		m, parent, home := newChainFleet(t,
			prompt(t, "01U1", "", "first question"),
			assistantEntry(t, "01A1", "01U1", "recorded answer"))
		child := chainStub(t, m, home, "01CHILDSESSION00000B")

		ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
			ChainParams{ChildPrompt: "continue"})
		require.NoError(t, err)
		waitChainState(t, m, ch.ID, ChainDone)
		require.Len(t, childSubmits(child), 1)

		require.Never(t, func() bool {
			for _, s := range m.Sessions() {
				if s.SessionID == parent.SessionID() && s.State == ChildExited {
					return true
				}
			}
			return false
		}, 3*chainWindow, chainTickEvery)
	})
}

func TestChainHandoffAttribution(t *testing.T) {
	t.Parallel()
	// the handoff carries the answer the final prompt earned: a human reply
	// after the chain's line owns the later responses, so the newest-text rule
	// never steals the wrong answer
	m, parent, home := newChainFleet(t)
	child := chainStub(t, m, home, "01CHILDSESSION00000B")

	parent.OnSubmit(func(p ctl.SubmitParams) {
		parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
			ID: "01U2", Type: string(session.TypeMessage),
			TS: 101, Data: mustJSON(session.MessageData{
				Message:  llm.Text(llm.RoleUser, p.Line),
				QueueIDs: []string{p.PendingID}}),
		}})
		parent.Broadcast(ctl.EventTurnStart, nil)
		parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
			ID: "01A2", ParentID: "01U2", Type: string(session.TypeMessage), TS: 102,
			Data: mustJSON(session.MessageData{
				Message: llm.Text(llm.RoleAssistant, "the chain's answer")}),
		}})
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		// the human continues the conversation before collection runs
		parent.WriteTranscript(t,
			finalPromptEntry(t, "01U3", "01A2", "human-later", "a human line"),
			assistantEntry(t, "01A3", "01U3", "a later answer"))
		parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
			ID: "01U3", ParentID: "01A2", Type: string(session.TypeMessage), TS: 103,
			Data: mustJSON(session.MessageData{
				Message:  llm.Text(llm.RoleUser, "a human line"),
				QueueIDs: []string{"human-later"}}),
		}})
		parent.Broadcast(ctl.EventEntryAppend, ctl.EntryData{Entry: ctl.Entry{
			ID: "01A3", ParentID: "01U3", Type: string(session.TypeMessage), TS: 104,
			Data: mustJSON(session.MessageData{
				Message: llm.Text(llm.RoleAssistant, "a later answer")}),
		}})
	})

	ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
		ChainParams{FinalPrompt: "summarize", ChildPrompt: "continue"})
	require.NoError(t, err)
	waitChainState(t, m, ch.ID, ChainDone)

	lines := childSubmits(child)
	require.Len(t, lines, 1)
	assert.Contains(t, lines[0], "the chain's answer")
	assert.NotContains(t, lines[0], "a later answer")
}

func TestChainFinalPromptRefusesDeadParent(t *testing.T) {
	t.Parallel()
	// a recorded-but-not-live parent can hand off its transcript, but a final
	// prompt can never run there, so create and edit both refuse it up front
	home := testutil.IsolateDir(t)
	child := chainPersistStub(t, home, "01CHILDSESSION00000B", "child.jsonl")
	m := startChainFleetAt(t, chainFleetConfig{store: newMemStore()}, home)
	waitForState(t, m, child.SessionID(), ChildOnline)
	writeSavedSession(t, home, "01PARENTSESSION00000A",
		prompt(t, "01U1", "", "first question"),
		assistantEntry(t, "01A1", "01U1", "recorded answer"))
	require.True(t, m.savedKnown("01PARENTSESSION00000A"))

	_, err := m.CreateChain(t.Context(), "01PARENTSESSION00000A", child.SessionID(),
		ChainParams{FinalPrompt: "wrap up", ChildPrompt: "continue"})
	require.ErrorIs(t, err, ErrChainParentGone)

	// without a final prompt the dead parent still chains from its transcript
	ch, err := m.CreateChain(t.Context(), "01PARENTSESSION00000A", child.SessionID(),
		ChainParams{ChildPrompt: "continue"})
	require.NoError(t, err)
	_, err = m.UpdateChain(t.Context(), ch.ID,
		ChainParams{FinalPrompt: "too late", ChildPrompt: "continue"})
	require.ErrorIs(t, err, ErrChainParentGone)
}
