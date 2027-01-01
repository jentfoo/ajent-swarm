package fleet

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	fleettest "github.com/jentfoo/ajent-swarm/pkg/fleet/fleettest"
	"github.com/jentfoo/ajent-swarm/pkg/testutil"
	"github.com/jentfoo/ajent/pkg/ctl"
	"github.com/jentfoo/ajent/pkg/session"
)

// recoveryEnv bundles a launch-capable manager over every store recovery
// touches, started after the test seeded its dead rows.
type recoveryEnv struct {
	m    *Manager
	home string
	ws   string
	ms   *memStore
}

// recoverySeed lets a test lay state down before the manager starts.
type recoverySeed struct {
	ms   *memStore
	home string
	ws   string
	// saved answers the home's saved-session listing, a seed may swap it
	saved func() ([]session.Listed, error)
}

// newRecoveryEnv isolates a home and starts a fast manager wired for
// launching and recovery, after seed ran.
func newRecoveryEnv(t *testing.T, seed func(t *testing.T, s *recoverySeed)) *recoveryEnv {
	t.Helper()
	skipWithoutProcStart(t)
	home := testutil.IsolateDir(t)
	s := &recoverySeed{
		ms: newMemStore(), home: home,
		saved: savedAt(home),
	}
	s.ws = filepath.Join(home, "workspace")
	require.NoError(t, os.MkdirAll(s.ws, 0o700))
	if seed != nil {
		seed(t, s)
	}
	m := New(Options{
		Log:            testLogger(),
		Discover:       discoverAt(home),
		SavedSessions:  s.saved,
		PollInterval:   testPoll,
		BackoffBase:    testBackoff,
		BackoffMax:     testBackoffHi,
		ParkIdleWindow: chainWindow,
		ChainPoll:      chainTickEvery,
		Store:          s.ms,
		AjentBin:       writeStubBin(t, home),
		ChildrenDir:    filepath.Join(home, "children"),
		LaunchWait:     5 * time.Second,
		AwaitPoll:      5 * time.Millisecond,
		ExitGrace:      40 * time.Millisecond,
		TermGrace:      40 * time.Millisecond,
	})
	m.Start(t.Context())
	t.Cleanup(m.Stop)
	return &recoveryEnv{m: m, home: home, ws: s.ws, ms: s.ms}
}

// lostRow writes one dead swarm child row for a session with its launch facts.
func (s *recoverySeed) lostRow(t *testing.T, sid, model, prefix string) {
	t.Helper()
	_, err := s.ms.CreateChild(t.Context(), ChildRecord{
		PID: deadPID(t), SessionID: sid, Workspace: s.ws, Argv: "--serve",
		StartedAt: time.Now().Add(-time.Hour), LaunchMode: string(LaunchNew),
		Model: model, CommandPrefix: prefix,
	})
	require.NoError(t, err)
}

// seedRecord persists a record whose payload carries entries.
func (s *recoverySeed) seedRecord(t *testing.T, rec RecoveryRecord, entries ...recoveryEntry) {
	t.Helper()
	payload, err := json.Marshal(recoveryPayload{Version: 1, Entries: entries})
	require.NoError(t, err)
	rec.Payload = string(payload)
	require.NoError(t, s.ms.SaveRecovery(t.Context(), rec))
}

// failSaved swaps the seed's listing for one that fails until released,
// falling back to the real listing after. Answers the release gate.
func (s *recoverySeed) failSaved() *atomic.Bool {
	listing := s.saved
	var down atomic.Bool
	down.Store(true)
	s.saved = func() ([]session.Listed, error) {
		if down.Load() {
			return nil, errors.New("saved-session scan down")
		}
		return listing()
	}
	return &down
}

// childRowOf reads one child row by session id.
func childRowOf(t *testing.T, ms *memStore, sid string) ChildRecord {
	t.Helper()
	rows, err := ms.Children(t.Context())
	require.NoError(t, err)
	for _, rec := range rows {
		if rec.SessionID == sid {
			return rec
		}
	}
	t.Fatalf("no child row for %s", sid)
	return ChildRecord{}
}

// entryOf reads one recovery entry by session id.
func entryOf(t *testing.T, m *Manager, sid string) RecoveryEntry {
	t.Helper()
	for _, e := range m.Recovery().Entries {
		if e.SessionID == sid {
			return e
		}
	}
	t.Fatalf("no recovery entry for %s", sid)
	return RecoveryEntry{}
}

// waitStatus blocks until one entry reaches a status.
func waitStatus(t *testing.T, m *Manager, sid, status string) RecoveryEntry {
	t.Helper()
	var entry RecoveryEntry
	require.Eventually(t, func() bool {
		entry = entryOf(t, m, sid)
		return entry.Status == status
	}, 15*time.Second, testPoll)
	return entry
}

// waitState blocks until the record reaches a lifecycle state.
func waitState(t *testing.T, m *Manager, state string) {
	t.Helper()
	require.Eventually(t, func() bool { return m.Recovery().State == state }, 5*time.Second, testPoll)
}

// runHeld reports whether one registered run carries no pump.
func runHeld(t *testing.T, m *Manager, id string) bool {
	t.Helper()
	m.mu.Lock()
	defer m.mu.Unlock()
	run, ok := m.chains[id]
	require.True(t, ok)
	return run.held
}

// serveLaunched binds a stub at the socket a launched stub child registered,
// so the fleet attaches to the new process, and answers the stub.
func serveLaunched(t *testing.T, env *recoveryEnv, sid, transcript string,
	entries ...session.Entry,
) *fleettest.Stub {
	t.Helper()
	require.Eventually(t, func() bool {
		_, err := os.Stat(stubRecordPath(env.home, sid))
		return err == nil
	}, 5*time.Second, testPoll)
	body, err := os.ReadFile(stubRecordPath(env.home, sid))
	require.NoError(t, err)
	var rec struct {
		PID int `json:"pid"`
	}
	require.NoError(t, json.Unmarshal(body, &rec))
	require.Positive(t, rec.PID)

	f := fleettest.New(t, env.home, fleettest.Options{
		SessionID: sid, Token: "stubtok", PID: rec.PID, Transcript: transcript,
		Entries: entries, // seeded before the listener: the attach backfill must see them
	})
	// no SetSnapshot here: it would replace the seeded head, and the defaults
	// already name this session
	waitForState(t, env.m, sid, ChildOnline)
	return f
}

// armLaunch points the stub child at a socket a test binds after the launch.
func armLaunch(t *testing.T, env *recoveryEnv, sid string) string {
	t.Helper()
	sock := filepath.Join(env.home, "control", sid, "stubtok.sock")
	stubChildEnv(t, env.home, "serve", sid, sock)
	return sock
}

func TestDetectRecovery(t *testing.T) {
	t.Parallel()
	t.Run("dead_rows_open_pending_record", func(t *testing.T) {
		t.Parallel()
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.lostRow(t, "01LOSTRESUMABLE001", "anthropic/claude-x", "uv run")
			s.lostRow(t, "01LOSTEMPTY0000002", "", "")
			writeSavedSession(t, s.home, "01LOSTRESUMABLE001",
				prompt(t, "01U1", "", "question"), assistantEntry(t, "01A1", "01U1", "answer"))
		})

		reply := env.m.Recovery()
		assert.Equal(t, RecoveryStatePending, reply.State)
		assert.Equal(t, RecoveryStatePending, env.m.RecoveryState())
		require.Len(t, reply.Entries, 2)
		resumable := entryOf(t, env.m, "01LOSTRESUMABLE001")
		assert.Equal(t, RecoveryStatusLost, resumable.Status)
		assert.True(t, resumable.Resumable)
		assert.False(t, resumable.Blocked)
		assert.Equal(t, "anthropic/claude-x", resumable.Model)
		assert.Equal(t, "uv run", resumable.CommandPrefix)
		assert.Equal(t, env.ws, resumable.Workspace)
		assert.Equal(t, SpawnedBySwarm, resumable.Origin)
		assert.False(t, entryOf(t, env.m, "01LOSTEMPTY0000002").Resumable)

		// the exit marks persisted after the record named the loss
		rec := childRowOf(t, env.ms, "01LOSTRESUMABLE001")
		assert.Equal(t, "not running when the service started", rec.ExitNote)
		stored := env.ms.recoveryRecord()
		assert.Equal(t, RecoveryStatePending, stored.State)
		assert.Contains(t, stored.Payload, "01LOSTRESUMABLE001")

		// nothing lost reads empty
		assert.True(t, env.m.lostSession("01LOSTRESUMABLE001"))
		assert.False(t, env.m.lostSession("01UNKNOWN000000000"))
	})

	t.Run("excludes_one_shots_unserved_and_live", func(t *testing.T) {
		t.Parallel()
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.lostRow(t, "01LOST0000000000001", "", "")
			// a row that never served
			_, err := s.ms.CreateChild(t.Context(), ChildRecord{
				PID: deadPID(t), Workspace: s.ws, StartedAt: time.Now().Add(-time.Hour),
			})
			require.NoError(t, err)
			// a one-shot the cli prompted, never resumed
			_, err = s.ms.CreateChild(t.Context(), ChildRecord{
				PID: deadPID(t), SessionID: "01ONESHOT00000000001", Workspace: s.ws,
				StartedAt: time.Now().Add(-time.Hour), Origin: SpawnedByExternal, Oneshot: true,
			})
			require.NoError(t, err)
			// a session someone resumed by hand while the service was down
			s.lostRow(t, "01LIVEBYHAND0000001", "", "")
			live := fleettest.New(t, s.home, fleettest.Options{SessionID: "01LIVEBYHAND0000001"})
			live.SetSnapshot(ctl.State{Session: ctl.Session{ID: live.SessionID()}})
			live.WriteRegistry(t, os.Getpid(), time.Now())
		})

		reply := env.m.Recovery()
		require.Len(t, reply.Entries, 1)
		assert.Equal(t, "01LOST0000000000001", reply.Entries[0].SessionID)
		assert.Equal(t, RecoveryStatePending, reply.State)
	})

	t.Run("newest_row_per_session", func(t *testing.T) {
		t.Parallel()
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			_, err := s.ms.CreateChild(t.Context(), ChildRecord{
				PID: deadPID(t), SessionID: "01TWICERESUMED0001", Workspace: "/old/ws",
				StartedAt: time.Now().Add(-2 * time.Hour), Model: "old/model",
			})
			require.NoError(t, err)
			s.lostRow(t, "01TWICERESUMED0001", "new/model", "")
		})

		reply := env.m.Recovery()
		require.Len(t, reply.Entries, 1)
		assert.Equal(t, "new/model", reply.Entries[0].Model)
		assert.Equal(t, env.ws, reply.Entries[0].Workspace)
	})

	t.Run("skipped_record_carries_without_new_prompt", func(t *testing.T) {
		t.Parallel()
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.seedRecord(t,
				RecoveryRecord{State: RecoveryStateSkipped, CreatedAt: 10, UpdatedAt: 20, ResolvedAt: 20},
				recoveryEntry{SessionID: "01SKIPPED0000000001", ChildID: 7, Workspace: s.ws,
					Status: RecoveryStatusSkipped, Detail: "skipped"})
		})

		reply := env.m.Recovery()
		assert.Equal(t, RecoveryStateSkipped, reply.State)
		assert.Empty(t, env.m.RecoveryState()) // the gate stays open
		require.Len(t, reply.Entries, 1)
		assert.Equal(t, RecoveryStatusSkipped, reply.Entries[0].Status)
		assert.True(t, env.m.lostSession("01SKIPPED0000000001")) // chains still wait on it
	})

	t.Run("new_loss_reopens_a_skipped_record", func(t *testing.T) {
		t.Parallel()
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.seedRecord(t,
				RecoveryRecord{State: RecoveryStateSkipped, CreatedAt: 10, UpdatedAt: 20, ResolvedAt: 20},
				recoveryEntry{SessionID: "01SKIPPED0000000001", ChildID: 7, Workspace: s.ws,
					Status: RecoveryStatusSkipped, Detail: "skipped"})
			s.lostRow(t, "01NEWLOSS00000000001", "", "")
		})

		reply := env.m.Recovery()
		assert.Equal(t, RecoveryStatePending, reply.State)
		require.Len(t, reply.Entries, 2)
		assert.Equal(t, RecoveryStatusSkipped, entryOf(t, env.m, "01SKIPPED0000000001").Status)
		assert.Equal(t, RecoveryStatusLost, entryOf(t, env.m, "01NEWLOSS00000000001").Status)
	})

	t.Run("interrupted_resume_resets_to_pending", func(t *testing.T) {
		t.Parallel()
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.seedRecord(t, RecoveryRecord{State: RecoveryStateResuming, CreatedAt: 10, UpdatedAt: 20},
				recoveryEntry{SessionID: "01STARTING0000000001", ChildID: 7, Workspace: s.ws,
					Status: RecoveryStatusStarting},
				recoveryEntry{SessionID: "01FAILED0000000000002", ChildID: 8, Workspace: s.ws,
					Status: RecoveryStatusFailed, Detail: "no model configured"})
		})

		reply := env.m.Recovery()
		assert.Equal(t, RecoveryStatePending, reply.State)
		assert.Equal(t, RecoveryStatusLost, entryOf(t, env.m, "01STARTING0000000001").Status)
		assert.Equal(t, RecoveryStatusLost, entryOf(t, env.m, "01FAILED0000000000002").Status)
	})

	t.Run("failed_attempt_reopens_the_prompt", func(t *testing.T) {
		t.Parallel()
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.seedRecord(t,
				RecoveryRecord{State: RecoveryStateResumed, CreatedAt: 10, UpdatedAt: 20, ResolvedAt: 20},
				recoveryEntry{SessionID: "01FAILED0000000000002", ChildID: 8, Workspace: s.ws,
					Status: RecoveryStatusFailed, Detail: "no model configured"},
				recoveryEntry{SessionID: "01SKIPPED0000000001", ChildID: 7, Workspace: s.ws,
					Status: RecoveryStatusSkipped, Detail: "skipped"})
		})

		reply := env.m.Recovery()
		assert.Equal(t, RecoveryStatePending, reply.State)
		assert.Equal(t, RecoveryStatePending, env.m.RecoveryState()) // the gate closes again
		assert.Zero(t, reply.ResolvedAt)
		assert.Equal(t, int64(10), reply.CreatedAt) // the loss is not new, only the attempt
		require.Len(t, reply.Entries, 2)
		failed := entryOf(t, env.m, "01FAILED0000000000002")
		assert.Equal(t, RecoveryStatusLost, failed.Status)
		assert.Equal(t, "no model configured", failed.Detail) // the old failure explains the re-offer
		assert.Equal(t, RecoveryStatusSkipped, entryOf(t, env.m, "01SKIPPED0000000001").Status)

		// the operator can decline the failed work again
		reply, err := env.m.SkipRecovery()
		require.NoError(t, err)
		assert.Equal(t, RecoveryStateSkipped, reply.State)
		assert.Empty(t, env.m.RecoveryState())
	})

	t.Run("failed_attempt_retries_after_restart", func(t *testing.T) {
		t.Parallel()
		const sid = "01FAILED0000000000002"
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.seedRecord(t,
				RecoveryRecord{State: RecoveryStateResumed, CreatedAt: 10, UpdatedAt: 20, ResolvedAt: 20},
				recoveryEntry{SessionID: sid, ChildID: 8, Workspace: s.ws, Status: RecoveryStatusFailed,
					Detail: "did not start in time"})
			writeSavedSession(t, s.home, sid, prompt(t, "01U1", "", "question"))
		})

		assert.Equal(t, RecoveryStatePending, env.m.Recovery().State)
		armLaunch(t, env, sid)
		_, err := env.m.ResumeRecovery(t.Context(), nil)
		require.NoError(t, err)
		serveLaunched(t, env, sid, "retried.jsonl", prompt(t, "01U1", "", "question"))
		assert.Equal(t, RecoveryStatusResumed, waitStatus(t, env.m, sid, RecoveryStatusResumed).Status)
		waitState(t, env.m, RecoveryStateResumed)
	})

	t.Run("failed_attempt_newer_row_reopens", func(t *testing.T) {
		t.Parallel()
		const sid = "01FAILED0000000000002"
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.seedRecord(t,
				RecoveryRecord{State: RecoveryStateResumed, CreatedAt: 10, UpdatedAt: 20, ResolvedAt: 20},
				recoveryEntry{SessionID: sid, ChildID: 8, Workspace: s.ws, Status: RecoveryStatusFailed,
					Detail: "exited before serving"})
			s.lostRow(t, sid, "", "") // the failed launch's own dead row
		})

		reply := env.m.Recovery()
		assert.Equal(t, RecoveryStatePending, reply.State)
		require.Len(t, reply.Entries, 1)
		entry := entryOf(t, env.m, sid)
		assert.Equal(t, RecoveryStatusLost, entry.Status)
		assert.Equal(t, "exited before serving", entry.Detail)
		assert.Equal(t, int64(10), reply.CreatedAt)
	})

	t.Run("reopened_entry_live_stays_settled", func(t *testing.T) {
		t.Parallel()
		const sid = "01FAILED0000000000002"
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.seedRecord(t,
				RecoveryRecord{State: RecoveryStateResumed, CreatedAt: 10, UpdatedAt: 20, ResolvedAt: 20},
				recoveryEntry{SessionID: sid, ChildID: 8, Workspace: s.ws, Status: RecoveryStatusFailed,
					Detail: "did not start in time"})
			live := fleettest.New(t, s.home, fleettest.Options{SessionID: sid})
			live.SetSnapshot(ctl.State{Session: ctl.Session{ID: sid}})
			live.WriteRegistry(t, os.Getpid(), time.Now())
		})

		reply := env.m.Recovery()
		assert.Equal(t, RecoveryStateResumed, reply.State)
		require.Len(t, reply.Entries, 1)
		assert.Equal(t, RecoveryStatusResumed, reply.Entries[0].Status)
		assert.Positive(t, env.m.recoveredSince(sid))
	})

	t.Run("carried_session_live_again_resolves", func(t *testing.T) {
		t.Parallel()
		const sid = "01BACKBYHAND0000001"
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.seedRecord(t, RecoveryRecord{State: RecoveryStatePending, CreatedAt: 10, UpdatedAt: 20},
				recoveryEntry{SessionID: sid, ChildID: 7, Workspace: s.ws, Status: RecoveryStatusLost})
			live := fleettest.New(t, s.home, fleettest.Options{SessionID: sid})
			live.SetSnapshot(ctl.State{Session: ctl.Session{ID: sid}})
			live.WriteRegistry(t, os.Getpid(), time.Now())
		})

		reply := env.m.Recovery()
		assert.Equal(t, RecoveryStateResumed, reply.State)
		require.Len(t, reply.Entries, 1)
		assert.Equal(t, RecoveryStatusResumed, reply.Entries[0].Status)
		assert.False(t, env.m.lostSession(sid))
		assert.Positive(t, env.m.recoveredSince(sid))
		// the settled record persists nothing unresolved
		assert.NotContains(t, env.ms.recoveryRecord().Payload, sid)
	})

	t.Run("unreadable_payload_starts_over", func(t *testing.T) {
		t.Parallel()
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			require.NoError(t, s.ms.SaveRecovery(t.Context(), RecoveryRecord{
				State: RecoveryStatePending, CreatedAt: 10, UpdatedAt: 20, Payload: "{not json",
			}))
			s.lostRow(t, "01LOST0000000000001", "", "")
		})

		reply := env.m.Recovery()
		require.Len(t, reply.Entries, 1)
		assert.Equal(t, "01LOST0000000000001", reply.Entries[0].SessionID)
	})

	t.Run("failed_scan_reads_resumable", func(t *testing.T) {
		t.Parallel()
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.failSaved()
			s.lostRow(t, "01LOSTRECENT0000001", "", "")
			// the transcript exists, the scan just cannot read the listing
			writeSavedSession(t, s.home, "01LOSTRECENT0000001", prompt(t, "01U1", "", "question"))
		})

		reply := env.m.Recovery()
		assert.Equal(t, RecoveryStatePending, reply.State)
		require.Len(t, reply.Entries, 1)
		entry := reply.Entries[0]
		assert.Equal(t, RecoveryStatusLost, entry.Status)
		assert.True(t, entry.Resumable) // unknown, never absent
		assert.False(t, entry.Blocked)
	})
}

func TestRecoveryReply(t *testing.T) {
	t.Parallel()
	env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
		t.Helper()
		s.lostRow(t, "01LOSTPARENT000001", "", "")
		s.lostRow(t, "01LOSTCHILD0000002", "", "")
		require.NoError(t, s.ms.SaveChain(t.Context(), Chain{
			ID: "chn_lost", ParentID: "01LOSTPARENT000001", ChildID: "01LOSTCHILD0000002",
			ChildPrompt: strings.Repeat("c", recoveryPreviewRun+10), State: ChainWaiting,
			CreatedAt: 1, UpdatedAt: 1,
		}))
		require.NoError(t, s.ms.SaveChain(t.Context(), Chain{
			ID: "chn_peer", ParentID: "01LOSTCHILD0000002", ChildID: "01LIVEPEER00000003",
			FinalPrompt: "wrap up", ChildPrompt: "go on", State: ChainWaiting,
			CreatedAt: 2, UpdatedAt: 2,
		}))
		require.NoError(t, s.ms.SaveGroup(t.Context(), Group{
			ID: "grp_lost", Color: 3, CreatedAt: 1, UpdatedAt: 1,
		}))
		require.NoError(t, s.ms.AssignSessions(t.Context(), "grp_lost",
			[]string{"01LOSTPARENT000001", "01LIVEPEER00000003"}))
		_, err := s.ms.SavePark(t.Context(), ParkedPrompt{
			SessionID: "01LOSTPARENT000001", Line: "next please", QueuedAt: time.Now(),
		})
		require.NoError(t, err)
		writeSavedSession(t, s.home, "01LOSTPARENT000001", prompt(t, "01U1", "", "question"))
	})
	chainStubWorkspace(t, env.m, env.home, "01LIVEPEER00000003", env.ws)

	reply := env.m.Recovery()
	require.Len(t, reply.Entries, 2)
	parent := entryOf(t, env.m, "01LOSTPARENT000001")
	child := entryOf(t, env.m, "01LOSTCHILD0000002")
	assert.Equal(t, "01LOSTCHILD0000002", parent.DeliveringTo)
	assert.Equal(t, "chn_lost", parent.DeliveringID)
	assert.Equal(t, "01LOSTPARENT000001", child.ChainedOn)
	assert.Equal(t, "chn_lost", child.ChainedOnID)
	assert.Equal(t, "01LIVEPEER00000003", child.DeliveringTo)
	assert.Equal(t, "grp_lost", parent.GroupID)
	assert.Equal(t, 3, parent.GroupColor)
	assert.Equal(t, 1, parent.Parked)
	assert.Equal(t, "next please", parent.ParkedPrompt)

	require.Len(t, reply.Chains, 2)
	lost := reply.Chains[0]
	assert.Equal(t, "chn_lost", lost.ID)
	assert.Len(t, []rune(lost.ChildPrompt), recoveryPreviewRun+1) // clipped with an ellipsis
	assert.True(t, parent.Resumable)

	require.Len(t, reply.Peers, 1)
	assert.Equal(t, "01LIVEPEER00000003", reply.Peers[0].SessionID)
	assert.Equal(t, "live", reply.Peers[0].State)
	assert.Equal(t, env.ws, reply.Peers[0].Workspace)

	// a group with a lost member survives the prune once adoption settled
	env.m.groupsAdopted.Store(true)
	env.m.mu.Lock()
	env.m.pruneGroupsLocked()
	env.m.mu.Unlock()
	_, ok := env.m.Group("grp_lost")
	assert.True(t, ok)
}

func TestResumeRecoverySelection(t *testing.T) {
	t.Parallel()
	seed := func(t *testing.T, s *recoverySeed) {
		t.Helper()
		s.lostRow(t, "01LOSTPARENT000001", "", "")
		s.lostRow(t, "01LOSTCHILD0000002", "", "")
		require.NoError(t, s.ms.SaveChain(t.Context(), Chain{
			ID: "chn_lost", ParentID: "01LOSTPARENT000001", ChildID: "01LOSTCHILD0000002",
			ChildPrompt: "go", State: ChainWaiting, CreatedAt: 1, UpdatedAt: 1,
		}))
		writeSavedSession(t, s.home, "01LOSTPARENT000001", prompt(t, "01U1", "", "question"))
		writeSavedSession(t, s.home, "01LOSTCHILD0000002", prompt(t, "01U2", "", "question"))
	}

	t.Run("child_without_parent_refuses", func(t *testing.T) {
		t.Parallel()
		env := newRecoveryEnv(t, seed)
		_, err := env.m.ResumeRecovery(t.Context(), []string{"01LOSTCHILD0000002"})
		require.ErrorIs(t, err, ErrRecoverySelection)
		assert.Contains(t, err.Error(), "chained below 01LOSTPARENT000001")
		// the record still awaits a decision
		assert.Equal(t, RecoveryStatePending, env.m.Recovery().State)
	})

	t.Run("unknown_and_empty_refuse", func(t *testing.T) {
		t.Parallel()
		env := newRecoveryEnv(t, seed)
		_, err := env.m.ResumeRecovery(t.Context(), []string{"01NOPE00000000000001"})
		require.ErrorIs(t, err, ErrRecoverySelection)
		_, err = env.m.ResumeRecovery(t.Context(), []string{})
		require.ErrorIs(t, err, ErrRecoverySelection)
		assert.Equal(t, RecoveryStatePending, env.m.Recovery().State)
	})

	t.Run("not_pending_refuses", func(t *testing.T) {
		t.Parallel()
		env := newRecoveryEnv(t, seed)
		reply, err := env.m.SkipRecovery()
		require.NoError(t, err)
		assert.Equal(t, RecoveryStateSkipped, reply.State)
		_, err = env.m.ResumeRecovery(t.Context(), nil)
		require.ErrorIs(t, err, ErrRecoveryNotPending)
		_, err = env.m.SkipRecovery()
		require.ErrorIs(t, err, ErrRecoveryNotPending)
	})

	t.Run("without_record_refuses", func(t *testing.T) {
		t.Parallel()
		env := newRecoveryEnv(t, nil)
		_, err := env.m.ResumeRecovery(t.Context(), nil)
		require.ErrorIs(t, err, ErrRecoveryNotPending)
		assert.Empty(t, env.m.Recovery().State)
		assert.Empty(t, env.m.Recovery().Entries)
	})
}

func TestResumeRecovery(t *testing.T) {
	t.Parallel()
	t.Run("resume_relaunches_and_held_chain_waits_for_a_turn", func(t *testing.T) {
		t.Parallel()
		const parentID = "01LOSTPARENT000001"
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.lostRow(t, parentID, "anthropic/claude-x", "")
			writeSavedSession(t, s.home, parentID, prompt(t, "01U1", "", "old question"),
				assistantEntry(t, "01A1", "01U1", "recorded before the crash"))
			require.NoError(t, s.ms.SaveChain(t.Context(), Chain{
				ID: "chn_bare", ParentID: parentID, ChildID: "01LIVECHILD0000002",
				ChildPrompt: "continue", PendingID: "pd1", State: ChainWaiting,
				CreatedAt: 1, UpdatedAt: 1,
			}))
		})
		child := chainStub(t, env.m, env.home, "01LIVECHILD0000002")
		// the chain touched a lost parent, so it restored without a pump
		require.True(t, runHeld(t, env.m, "chn_bare"))
		require.Never(t, func() bool { return len(childSubmits(child)) > 0 }, 200*time.Millisecond, 20*time.Millisecond)

		armLaunch(t, env, parentID)
		reply, err := env.m.ResumeRecovery(t.Context(), nil)
		require.NoError(t, err)
		assert.Equal(t, RecoveryStateResuming, reply.State)

		// the transcript predates the recovery, so it is no review point
		parent := serveLaunched(t, env, parentID, "parent.jsonl",
			prompt(t, "01U1", "", "old question"),
			assistantEntry(t, "01A1", "01U1", "recorded before the crash"))
		assert.Equal(t, RecoveryStatusResumed, waitStatus(t, env.m, parentID, RecoveryStatusResumed).Status)
		require.Eventually(t, func() bool { return !runHeld(t, env.m, "chn_bare") }, 3*time.Second, testPoll)
		// the recorded conversation never releases a recovered parent
		require.Never(t, func() bool { return len(childSubmits(child)) > 0 }, 200*time.Millisecond, 20*time.Millisecond)

		// a fresh turn end after the recovery is the review point
		parent.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		require.Eventually(t, func() bool {
			return len(childSubmits(child)) > 0 && strings.HasSuffix(childSubmits(child)[0], "continue")
		}, 3*time.Second, testPoll)
		waitState(t, env.m, RecoveryStateResumed)

		// the launch rode the stored options, the model included
		rec, ok := env.ms.byPID(env.launchedPID(parentID))
		require.True(t, ok)
		assert.Equal(t, string(LaunchResume), rec.LaunchMode)
		assert.Equal(t, parentID, rec.LaunchTarget)
		assert.Equal(t, "anthropic/claude-x", rec.Model)
	})

	t.Run("resumed_final_keeps_its_answer", func(t *testing.T) {
		t.Parallel()
		const parentID = "01LOSTPARENT000001"
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.lostRow(t, parentID, "", "")
			writeSavedSession(t, s.home, parentID,
				finalPromptEntry(t, "01F1", "", "chn_final", "wrap up"),
				assistantEntry(t, "01A1", "01F1", "recorded answer"))
			require.NoError(t, s.ms.SaveChain(t.Context(), Chain{
				ID: "chn_final", ParentID: parentID, ChildID: "01LIVECHILD0000002",
				FinalPrompt: "wrap up", ChildPrompt: "continue", PendingID: "pd1",
				State: ChainFinal, Mark: "01F1", FinalAt: 5, CreatedAt: 1, UpdatedAt: 5,
			}))
		})
		child := chainStub(t, env.m, env.home, "01LIVECHILD0000002")
		armLaunch(t, env, parentID)

		_, err := env.m.ResumeRecovery(t.Context(), nil)
		require.NoError(t, err)
		parent := serveLaunched(t, env, parentID, "parent.jsonl",
			finalPromptEntry(t, "01F1", "", "chn_final", "wrap up"),
			assistantEntry(t, "01A1", "01F1", "recorded answer"))

		// the transcript kept the final turn, so the recorded entry binds and the
		// prompt never runs a second time
		require.Eventually(t, func() bool { return !runHeld(t, env.m, "chn_final") }, 3*time.Second, testPoll)
		require.Eventually(t, func() bool {
			return chainStateOf(t, env.m, "chn_final") == ChainDone
		}, 3*time.Second, testPoll)
		assert.Empty(t, parentSubmits(parent))
		lines := childSubmits(child)
		require.Len(t, lines, 1)
		assert.Contains(t, lines[0], "recorded answer")
		run := env.m.ChainList()[0]
		assert.Equal(t, "01F1", run.Mark)
		assert.Equal(t, 0, run.FinalAttempt)
	})

	t.Run("resumed_final_without_an_answer_runs_again", func(t *testing.T) {
		t.Parallel()
		const parentID = "01LOSTPARENT000001"
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.lostRow(t, parentID, "", "")
			// the crash cut the final turn before any answer committed
			writeSavedSession(t, s.home, parentID, finalPromptEntry(t, "01F1", "", "chn_final", "wrap up"))
			require.NoError(t, s.ms.SaveChain(t.Context(), Chain{
				ID: "chn_final", ParentID: parentID, ChildID: "01LIVECHILD0000002",
				FinalPrompt: "wrap up", ChildPrompt: "continue", PendingID: "pd1",
				State: ChainFinal, Mark: "01F1", FinalAt: 5, CreatedAt: 1, UpdatedAt: 5,
			}))
		})
		chainStub(t, env.m, env.home, "01LIVECHILD0000002")
		armLaunch(t, env, parentID)

		_, err := env.m.ResumeRecovery(t.Context(), nil)
		require.NoError(t, err)
		parent := serveLaunched(t, env, parentID, "parent.jsonl",
			finalPromptEntry(t, "01F1", "", "chn_final", "wrap up"))

		// the recorded turn earned no answer, so the prompt runs again under a
		// fresh pending id: the first attempt's entry under the bare id never
		// binds the re-run
		require.Eventually(t, func() bool {
			return len(submitParams(parent)) > 0
		}, 3*time.Second, testPoll)
		runs := submitParams(parent)
		require.Len(t, runs, 1)
		assert.Equal(t, "wrap up", runs[0].Line)
		assert.Equal(t, chainFinalPendingID("chn_final", 2), runs[0].PendingID)
		run := env.ms.chainRow("chn_final")
		assert.Equal(t, 2, run.FinalAttempt)
		assert.NotEqual(t, "01F1", run.Mark)
	})

	t.Run("resumed_final_failed_turn_waits", func(t *testing.T) {
		t.Parallel()
		const parentID = "01LOSTPARENT000001"
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.lostRow(t, parentID, "", "")
			// the final turn failed before the crash: its partial reply stopped
			// with an error, nothing clean ever answered the prompt
			writeSavedSession(t, s.home, parentID,
				finalPromptEntry(t, "01F1", "", "chn_final", "wrap up"),
				failedEntry(t, "01A1", "01F1", "half an answer"))
			require.NoError(t, s.ms.SaveChain(t.Context(), Chain{
				ID: "chn_final", ParentID: parentID, ChildID: "01LIVECHILD0000002",
				FinalPrompt: "wrap up", ChildPrompt: "continue", PendingID: "pd1",
				State: ChainFinal, Mark: "01F1", FinalAt: 5, CreatedAt: 1, UpdatedAt: 5,
			}))
		})
		child := chainStub(t, env.m, env.home, "01LIVECHILD0000002")
		armLaunch(t, env, parentID)

		_, err := env.m.ResumeRecovery(t.Context(), nil)
		require.NoError(t, err)
		parent := serveLaunched(t, env, parentID, "parent.jsonl",
			finalPromptEntry(t, "01F1", "", "chn_final", "wrap up"),
			failedEntry(t, "01A1", "01F1", "half an answer"))
		assert.Equal(t, RecoveryStatusResumed, waitStatus(t, env.m, parentID, RecoveryStatusResumed).Status)
		require.Eventually(t, func() bool { return !runHeld(t, env.m, "chn_final") }, 3*time.Second, testPoll)

		// the recorded failure is no answer and no reason to re-run: the human
		// owes a clean turn before anything lands
		require.Never(t, func() bool {
			return len(parentSubmits(parent)) > 0 || len(childSubmits(child)) > 0
		}, 5*chainWindow, chainTickEvery)
		assert.Equal(t, ChainFinal, chainStateOf(t, env.m, "chn_final"))

		humanTurn(parent, "01U2", "01A1", "finish it", "01A2", "whole answer")
		require.Eventually(t, func() bool {
			return chainStateOf(t, env.m, "chn_final") == ChainDone
		}, 3*time.Second, testPoll)
		lines := childSubmits(child)
		require.Len(t, lines, 1)
		assert.Contains(t, lines[0], "whole answer")
		assert.NotContains(t, lines[0], "half an answer")
	})

	t.Run("recreated_final_runs_its_prompt_again", func(t *testing.T) {
		t.Parallel()
		const oldID = "01LOSTPARENT000001"
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.lostRow(t, oldID, "", "")
			writeSavedSession(t, s.home, oldID, prompt(t, "01U1", "", "question"))
			require.NoError(t, s.ms.SaveChain(t.Context(), Chain{
				ID: "chn_final", ParentID: oldID, ChildID: "01LIVECHILD0000002",
				FinalPrompt: "wrap up", ChildPrompt: "continue", PendingID: "pd1",
				State: ChainFinal, Mark: "01F1", FinalAt: 5, CreatedAt: 1, UpdatedAt: 5,
			}))
		})
		chainStub(t, env.m, env.home, "01LIVECHILD0000002")
		// ajent dropped the transcript between detection and resume
		require.NoError(t, os.RemoveAll(filepath.Join(env.home, "sessions")))
		armLaunch(t, env, "01RECREATED00000001")

		_, err := env.m.ResumeRecovery(t.Context(), nil)
		require.NoError(t, err)
		require.Eventually(t, func() bool {
			_, err := os.Stat(stubRecordPath(env.home, "01RECREATED00000001"))
			return err == nil
		}, 5*time.Second, testPoll)
		body, err := os.ReadFile(stubRecordPath(env.home, "01RECREATED00000001"))
		require.NoError(t, err)
		var rec struct {
			PID int `json:"pid"`
		}
		require.NoError(t, json.Unmarshal(body, &rec))
		recreated := fleettest.New(t, env.home, fleettest.Options{
			SessionID: "01RECREATED00000001", Token: "stubtok", PID: rec.PID, Transcript: "new.jsonl",
		})
		recreated.SetSnapshot(ctl.State{Session: ctl.Session{ID: "01RECREATED00000001"}})

		waitStatus(t, env.m, oldID, RecoveryStatusRecreated)
		// the recreated parent lost the recorded answer, its final prompt runs
		// again on the new session under a fresh pending id
		require.Eventually(t, func() bool {
			return slices.Contains(parentSubmits(recreated), "wrap up")
		}, 3*time.Second, testPoll)
		run := env.ms.chainRow("chn_final")
		assert.Equal(t, "01RECREATED00000001", run.ParentID)
		assert.NotEqual(t, "01F1", run.Mark)
		assert.Equal(t, 2, run.FinalAttempt)
	})

	t.Run("missing_transcript_recreates_and_rebinds", func(t *testing.T) {
		t.Parallel()
		const oldID = "01LOSTPARENT000001"
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			// a no-op prefix the stub binary tolerates, the real one rides the row
			s.lostRow(t, oldID, "openai/gpt-x", "env")
			writeSavedSession(t, s.home, oldID, prompt(t, "01U1", "", "question"))
			require.NoError(t, s.ms.SaveChain(t.Context(), Chain{
				ID: "chn_down", ParentID: oldID, ChildID: "01LIVECHILD0000002",
				FinalPrompt: "wrap up", ChildPrompt: "continue", PendingID: "pd1",
				State: ChainWaiting, CreatedAt: 1, UpdatedAt: 1,
			}))
			require.NoError(t, s.ms.SaveGroup(t.Context(), Group{
				ID: "grp_rebind", Color: 2, CreatedAt: 1, UpdatedAt: 1,
			}))
			require.NoError(t, s.ms.AssignSessions(t.Context(), "grp_rebind", []string{oldID}))
			_, err := s.ms.SavePark(t.Context(), ParkedPrompt{
				SessionID: oldID, Line: "next please", QueuedAt: time.Now(),
			})
			require.NoError(t, err)
		})
		child := chainStub(t, env.m, env.home, "01LIVECHILD0000002")
		// ajent drops the transcript between detection and resume
		require.NoError(t, os.RemoveAll(filepath.Join(env.home, "sessions")))

		armLaunch(t, env, "01RECREATED00000001")
		_, err := env.m.ResumeRecovery(t.Context(), nil)
		require.NoError(t, err)
		require.Eventually(t, func() bool {
			_, err := os.Stat(stubRecordPath(env.home, "01RECREATED00000001"))
			return err == nil
		}, 5*time.Second, testPoll)
		// the recreate launch waits for its bind before rebinding, so the
		// stub must exist by then
		body, err := os.ReadFile(stubRecordPath(env.home, "01RECREATED00000001"))
		require.NoError(t, err)
		var rec struct {
			PID int `json:"pid"`
		}
		require.NoError(t, json.Unmarshal(body, &rec))
		recreated := fleettest.New(t, env.home, fleettest.Options{
			SessionID: "01RECREATED00000001", Token: "stubtok", PID: rec.PID, Transcript: "new.jsonl",
		})
		recreated.SetSnapshot(ctl.State{Session: ctl.Session{ID: "01RECREATED00000001"}})

		entry := waitStatus(t, env.m, oldID, RecoveryStatusRecreated)
		assert.Equal(t, "01RECREATED00000001", entry.NewSessionID)
		waitForState(t, env.m, "01RECREATED00000001", ChildOnline)
		waitState(t, env.m, RecoveryStateResumed)

		// every reference moved: the chain, the group, the parks, the record
		// the recreated launch rode the stored options
		launched, ok := env.ms.byPID(env.launchedPID("01RECREATED00000001"))
		require.True(t, ok)
		assert.Equal(t, string(LaunchNew), launched.LaunchMode)
		assert.Equal(t, "openai/gpt-x", launched.Model)
		assert.Equal(t, "env", launched.CommandPrefix)
		run := env.ms.chainRow("chn_down")
		assert.Equal(t, "01RECREATED00000001", run.ParentID)
		assert.Equal(t, ChainWaiting, run.State)
		g, ok := env.m.Group("grp_rebind")
		require.True(t, ok)
		assert.Equal(t, []string{"01RECREATED00000001"}, g.Members)
		// the moved parks reached the actor: at its attach, or through the verb
		require.Eventually(t, func() bool {
			env.m.mu.Lock()
			defer env.m.mu.Unlock()
			_, parked := env.m.restoredParks["01RECREATED00000001"]
			return !parked
		}, 3*time.Second, testPoll)
		assert.Len(t, env.ms.rebinds, 1)
		assert.False(t, env.m.lostSession(oldID))

		// the moved park flushes first, then the chain's final prompt runs on
		// the recreated parent, and nothing reaches the child before that
		// turn ends
		require.Eventually(t, func() bool {
			return slices.Contains(parentSubmits(recreated), "next please") &&
				slices.Contains(parentSubmits(recreated), "wrap up")
		}, 3*time.Second, testPoll)
		// the state flip lands on the pump after the stub saw the submits, the
		// review point then holds it past final
		require.Eventually(t, func() bool {
			st := chainStateOf(t, env.m, "chn_down")
			return st == ChainFinal || st == ChainHandoff || st == ChainDelivering
		}, 3*time.Second, testPoll)
		require.Never(t, func() bool { return len(childSubmits(child)) > 0 }, 200*time.Millisecond, 20*time.Millisecond)
	})

	t.Run("resolved_parent_no_longer_constrains", func(t *testing.T) {
		t.Parallel()
		const parentID = "01LOSTPARENT000001"
		const childID = "01LOSTCHILD0000002"
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.lostRow(t, parentID, "", "")
			s.lostRow(t, childID, "", "")
			writeSavedSession(t, s.home, parentID, prompt(t, "01U1", "", "question"))
			writeSavedSession(t, s.home, childID, prompt(t, "01U2", "", "question"))
			require.NoError(t, s.ms.SaveChain(t.Context(), Chain{
				ID: "chn_lost", ParentID: parentID, ChildID: childID,
				ChildPrompt: "go", State: ChainWaiting, CreatedAt: 1, UpdatedAt: 1,
			}))
		})

		// the parent comes back by hand while the record is still pending
		armLaunch(t, env, parentID)
		_, err := env.m.Launch(t.Context(), LaunchRequest{
			Workspace: env.ws, Mode: LaunchResume, Target: parentID,
		})
		require.NoError(t, err)
		serveLaunched(t, env, parentID, "parent.jsonl", prompt(t, "01U1", "", "question"))
		waitStatus(t, env.m, parentID, RecoveryStatusResumed)

		armLaunch(t, env, childID)
		_, err = env.m.ResumeRecovery(t.Context(), []string{childID})
		require.NoError(t, err)
	})

	t.Run("child_with_two_lost_parents_needs_both", func(t *testing.T) {
		t.Parallel()
		const childID = "01LOSTCHILD0000002"
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.lostRow(t, "01LOSTPARENT000001", "", "")
			s.lostRow(t, "01LOSTPARENT0000003", "", "")
			s.lostRow(t, childID, "", "")
			for _, parent := range []string{"01LOSTPARENT000001", "01LOSTPARENT0000003"} {
				require.NoError(t, s.ms.SaveChain(t.Context(), Chain{
					ID: "chn_" + parent, ParentID: parent, ChildID: childID,
					ChildPrompt: "go", State: ChainWaiting, CreatedAt: 1, UpdatedAt: 1,
				}))
			}
		})

		_, err := env.m.ResumeRecovery(t.Context(), []string{childID})
		require.ErrorIs(t, err, ErrRecoverySelection)
		// whichever parent the walk reaches first, the other one still owes
		_, err = env.m.ResumeRecovery(t.Context(), []string{childID, "01LOSTPARENT000001"})
		require.ErrorIs(t, err, ErrRecoverySelection)
		assert.Equal(t, RecoveryStatePending, env.m.Recovery().State)
	})

	t.Run("launch_refusal_fails_the_entry", func(t *testing.T) {
		t.Parallel()
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.lostRow(t, "01LOST0000000000001", "", "")
			writeSavedSession(t, s.home, "01LOST0000000000001", prompt(t, "01U1", "", "question"))
			// the recorded workspace no longer exists
			require.NoError(t, os.RemoveAll(s.ws))
		})
		_, err := env.m.ResumeRecovery(t.Context(), nil)
		require.NoError(t, err)
		entry := waitStatus(t, env.m, "01LOST0000000000001", RecoveryStatusFailed)
		assert.Contains(t, entry.Detail, "workspace")
		waitState(t, env.m, RecoveryStateResumed)
		assert.True(t, env.m.lostSession("01LOST0000000000001"))
	})

	t.Run("unselected_sessions_stay_skipped_and_chains_wait", func(t *testing.T) {
		t.Parallel()
		const keptID = "01LOSTKEPT0000000001"
		const skippedID = "01LOSTSKIPPED0000002"
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.lostRow(t, keptID, "", "")
			s.lostRow(t, skippedID, "", "")
			writeSavedSession(t, s.home, keptID, prompt(t, "01U1", "", "question"))
			writeSavedSession(t, s.home, skippedID, prompt(t, "01U2", "", "question"))
			require.NoError(t, s.ms.SaveChain(t.Context(), Chain{
				ID: "chn_kept", ParentID: keptID, ChildID: skippedID,
				ChildPrompt: "go", State: ChainWaiting, CreatedAt: 1, UpdatedAt: 1,
			}))
		})
		armLaunch(t, env, keptID)
		_, err := env.m.ResumeRecovery(t.Context(), []string{keptID})
		require.NoError(t, err)
		kept := serveLaunched(t, env, keptID, "kept.jsonl", prompt(t, "01U1", "", "question"))

		waitStatus(t, env.m, keptID, RecoveryStatusResumed)
		assert.Equal(t, RecoveryStatusSkipped, entryOf(t, env.m, skippedID).Status)
		waitState(t, env.m, RecoveryStateResumed)
		// the chain still owes its child, so it stays held whatever the parent does
		kept.Broadcast(ctl.EventTurnEnd, ctl.TurnEndData{Stop: "end_turn"})
		assert.True(t, runHeld(t, env.m, "chn_kept"))
		assert.Equal(t, ChainWaiting, chainStateOf(t, env.m, "chn_kept"))
		assert.Empty(t, env.m.RecoveryState()) // the gate opens anyway

		// the skipped child coming back by hand releases the chain
		armLaunch(t, env, skippedID)
		_, err = env.m.Launch(t.Context(), LaunchRequest{
			Workspace: env.ws, Mode: LaunchResume, Target: skippedID,
		})
		require.NoError(t, err)
		skipped := serveLaunched(t, env, skippedID, "skipped.jsonl", prompt(t, "01U2", "", "question"))
		require.Eventually(t, func() bool { return !runHeld(t, env.m, "chn_kept") }, 3*time.Second, testPoll)
		assert.Equal(t, RecoveryStatusResumed, entryOf(t, env.m, skippedID).Status)
		// the parent's review point already passed, the line lands on the child
		require.Eventually(t, func() bool { return len(childSubmits(skipped)) > 0 }, 3*time.Second, testPoll)
	})

	t.Run("failed_scan_still_resumes", func(t *testing.T) {
		t.Parallel()
		const lostID = "01LOSTRECENT0000001"
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.failSaved()
			s.lostRow(t, lostID, "", "")
			writeSavedSession(t, s.home, lostID, prompt(t, "01U1", "", "question"))
		})
		// the listing cannot confirm the transcript, the entry still reads resumable
		assert.True(t, entryOf(t, env.m, lostID).Resumable)

		// the resume runs anyway, the scan alone never selects recreation
		armLaunch(t, env, lostID)
		_, err := env.m.ResumeRecovery(t.Context(), nil)
		require.NoError(t, err)
		serveLaunched(t, env, lostID, "lost.jsonl", prompt(t, "01U1", "", "question"))
		assert.Equal(t, RecoveryStatusResumed, waitStatus(t, env.m, lostID, RecoveryStatusResumed).Status)

		// the launch rode the resume target even though the listing never read
		rec, ok := env.ms.byPID(env.launchedPID(lostID))
		require.True(t, ok)
		assert.Equal(t, string(LaunchResume), rec.LaunchMode)
		assert.Equal(t, lostID, rec.LaunchTarget)
	})

	t.Run("failed_scan_absent_recreates", func(t *testing.T) {
		t.Parallel()
		const lostID = "01LOSTRECENT0000001"
		var scanDown *atomic.Bool
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			scanDown = s.failSaved()
			s.lostRow(t, lostID, "", "")
			writeSavedSession(t, s.home, lostID, prompt(t, "01U1", "", "question"))
		})
		assert.True(t, entryOf(t, env.m, lostID).Resumable)

		// the scan recovers before the resume and proves the transcript gone
		scanDown.Store(false)
		require.NoError(t, os.RemoveAll(filepath.Join(env.home, "sessions")))
		armLaunch(t, env, "01RECREATED00000001")
		_, err := env.m.ResumeRecovery(t.Context(), nil)
		require.NoError(t, err)
		entry := waitStatus(t, env.m, lostID, RecoveryStatusRecreated)
		assert.NotEmpty(t, entry.NewSessionID)
		assert.Len(t, env.ms.rebinds, 1)
		waitState(t, env.m, RecoveryStateResumed)
	})

	t.Run("launches_overlap_while_pending", func(t *testing.T) {
		t.Parallel()
		const total = 6
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			for i := 1; i <= total; i++ {
				sid := fmt.Sprintf("01LOSTOVERLAP%05d", i)
				s.lostRow(t, sid, "", "")
				writeSavedSession(t, s.home, sid, prompt(t, fmt.Sprintf("01U%d", i), "", "question"))
			}
		})
		// no stub record: every launch pends out its window, so the spawned
		// rows show how many ran at once instead of one wave after another
		env.m.launchWait = 2 * time.Second
		_, err := env.m.ResumeRecovery(t.Context(), nil)
		require.NoError(t, err)
		require.Eventually(t, func() bool {
			rows, err := env.ms.Children(t.Context())
			return err == nil && len(rows) == total
		}, 500*time.Millisecond, testPoll)
	})

	t.Run("pending_recreate_binds_late", func(t *testing.T) {
		t.Parallel()
		const oldID = "01LOSTPENDING000001"
		const newID = "01LATEBOUND00000001"
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.lostRow(t, oldID, "", "")
		})
		// the replacement claims its session after the launch window, so the
		// recreate hands the bind to its watcher
		env.m.launchWait = 40 * time.Millisecond
		stubChildEnv(t, env.home, "late", newID,
			filepath.Join(env.home, "control", newID, "stubtok.sock"))
		_, err := env.m.ResumeRecovery(t.Context(), nil)
		require.NoError(t, err)
		entry := waitStatus(t, env.m, oldID, RecoveryStatusRecreated)
		assert.Equal(t, newID, entry.NewSessionID)
		assert.Len(t, env.ms.rebinds, 1)
		waitState(t, env.m, RecoveryStateResumed)
	})

	t.Run("pending_recreate_keeps_record_open", func(t *testing.T) {
		t.Parallel()
		const oldID = "01LOSTPENDING000002"
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.lostRow(t, oldID, "", "")
			// an unknown stub mode hangs the child without recording, so the
			// replacement never binds
			stubChildEnv(t, s.home, "hang", "", "")
		})
		env.m.launchWait = 40 * time.Millisecond
		_, err := env.m.ResumeRecovery(t.Context(), nil)
		require.NoError(t, err)
		waitStatus(t, env.m, oldID, RecoveryStatusStarting)
		// the detached finalizer owns the outcome, the gate stays closed
		require.Never(t, func() bool { return env.m.Recovery().State == RecoveryStateResumed },
			300*time.Millisecond, testPoll)
	})
}

// launchedPID answers the pid of the row serving one session.
func (env *recoveryEnv) launchedPID(sid string) int {
	env.m.mu.Lock()
	defer env.m.mu.Unlock()
	if cp, ok := env.m.childBySession[sid]; ok {
		return cp.rec.PID
	}
	return 0
}

// parentSubmits reads every line one stub received through submit.
func parentSubmits(f *fleettest.Stub) []string { return childSubmits(f) }

func TestHeldChain(t *testing.T) {
	t.Parallel()
	const parentID = "01LOSTPARENT000001"
	newHeld := func(t *testing.T) (*recoveryEnv, *fleettest.Stub) {
		t.Helper()
		env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
			t.Helper()
			s.lostRow(t, parentID, "", "")
			writeSavedSession(t, s.home, parentID, prompt(t, "01U1", "", "question"))
			require.NoError(t, s.ms.SaveChain(t.Context(), Chain{
				ID: "chn_held", ParentID: parentID, ChildID: "01LIVECHILD0000002",
				FinalPrompt: "wrap up", ChildPrompt: "continue", State: ChainWaiting,
				CreatedAt: 1, UpdatedAt: 1,
			}))
		})
		child := chainStub(t, env.m, env.home, "01LIVECHILD0000002")
		require.True(t, runHeld(t, env.m, "chn_held"))
		return env, child
	}

	t.Run("edit_lands_in_place", func(t *testing.T) {
		t.Parallel()
		env, _ := newHeld(t)
		ch, err := env.m.UpdateChain(t.Context(), "chn_held", ChainParams{
			FinalPrompt: "wrap up", ChildPrompt: "edited",
		})
		require.NoError(t, err)
		assert.Equal(t, "edited", ch.ChildPrompt)
		assert.Equal(t, "edited", env.ms.chainRow("chn_held").ChildPrompt)
		assert.True(t, runHeld(t, env.m, "chn_held"))
		// a held run may gain or drop its final prompt, the pump waits for the
		// parent either way
		ch, err = env.m.UpdateChain(t.Context(), "chn_held", ChainParams{
			ChildPrompt: "x", FinalPrompt: "new final",
		})
		require.NoError(t, err)
		assert.Equal(t, "new final", ch.FinalPrompt)
		assert.Equal(t, ChainWaiting, ch.State)
	})

	t.Run("cancel_lands_without_a_pump", func(t *testing.T) {
		t.Parallel()
		env, _ := newHeld(t)
		require.NoError(t, env.m.CancelChain(t.Context(), "chn_held"))
		assert.Equal(t, ChainCanceled, chainStateOf(t, env.m, "chn_held"))
		require.NoError(t, env.m.CancelChain(t.Context(), "chn_held")) // terminal answers clean
	})

	t.Run("stop_live_child_parks_nothing_held", func(t *testing.T) {
		t.Parallel()
		env, child := newHeld(t)
		exitOnSubmit(child)
		require.NoError(t, env.m.StopSession(t.Context(), "01LIVECHILD0000002"))
		// the held chain touched the stopped child, its teardown lands by choice
		assert.Equal(t, ChainCanceled, chainStateOf(t, env.m, "chn_held"))
	})

	t.Run("stop_lost_parent_ends_its_links", func(t *testing.T) {
		t.Parallel()
		env, _ := newHeld(t)
		// an ended session stops quietly, and the stop lands the chains that
		// touch it the way any confirmed stop does: work behind it is stranded
		require.NoError(t, env.m.StopSession(t.Context(), parentID))
		assert.Equal(t, ChainFailed, chainStateOf(t, env.m, "chn_held"))
		assert.False(t, runHeld(t, env.m, "chn_held"))
	})
}

// TestRecoveryPendingStops pins that a delivered stop owed by a lost parent is
// dropped rather than fired on a session the operator brings back.
func TestRecoveryPendingStops(t *testing.T) {
	t.Parallel()
	env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
		t.Helper()
		s.lostRow(t, "01LOSTPARENT000001", "", "")
		writeSavedSession(t, s.home, "01LOSTPARENT000001", prompt(t, "01U1", "", "question"))
		require.NoError(t, s.ms.SaveChain(t.Context(), Chain{
			ID: "chn_done", ParentID: "01LOSTPARENT000001", ChildID: "01LIVECHILD0000002",
			ChildPrompt: "go", State: ChainDone, StopParent: true, CreatedAt: 1, UpdatedAt: 1,
		}))
	})
	chainStub(t, env.m, env.home, "01LIVECHILD0000002")
	env.m.mu.Lock()
	_, armed := env.m.pendingStops["01LOSTPARENT000001"]
	env.m.mu.Unlock()
	assert.False(t, armed)
}

// TestRecoverySettle pins that a resume stays resuming while a launch is still
// starting, so the gate opens only once every outcome is known.
func TestRecoverySettle(t *testing.T) {
	t.Parallel()
	const sid = "01LOST0000000000001"
	env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
		t.Helper()
		s.lostRow(t, sid, "", "")
	})

	env.m.mu.Lock()
	env.m.recovery.state = RecoveryStateResuming
	env.m.recovery.resuming = false
	env.m.setRecoveryStatusLocked(sid, RecoveryStatusStarting, "replaying its transcript")
	env.m.settleRecoveryLocked()
	assert.Equal(t, RecoveryStateResuming, env.m.recovery.state)
	// the detached finalizer reports the child's death, which closes the record
	env.m.setRecoveryStatusLocked(sid, RecoveryStatusFailed, "exited before serving")
	assert.Equal(t, RecoveryStateResumed, env.m.recovery.state)
	assert.Positive(t, env.m.recovery.resolvedAt)
	env.m.mu.Unlock()
	assert.Empty(t, env.m.RecoveryState())
}

// TestRecoveryNamedRecreate pins that a session launched under a name
// recreates under the same name, so a job or resume targeting the name keeps
// reaching it.
func TestRecoveryNamedRecreate(t *testing.T) {
	t.Parallel()
	const oldID = "01LOSTNAMED00000001"
	env := newRecoveryEnv(t, func(t *testing.T, s *recoverySeed) {
		t.Helper()
		_, err := s.ms.CreateChild(t.Context(), ChildRecord{
			PID: deadPID(t), SessionID: oldID, Workspace: s.ws, Argv: "--serve",
			StartedAt: time.Now().Add(-time.Hour), LaunchMode: string(LaunchSession),
			LaunchTarget: "daily",
		})
		require.NoError(t, err)
	})

	armLaunch(t, env, "01RECREATED00000001")
	_, err := env.m.ResumeRecovery(t.Context(), nil)
	require.NoError(t, err)
	require.Eventually(t, func() bool {
		_, err := os.Stat(stubRecordPath(env.home, "01RECREATED00000001"))
		return err == nil
	}, 5*time.Second, testPoll)
	// the recreate binds the row only after discovery sees the stub's record,
	// so the launch facts are read once the entry settles
	entry := waitStatus(t, env.m, oldID, RecoveryStatusRecreated)

	launched, ok := env.ms.byPID(env.launchedPID("01RECREATED00000001"))
	require.True(t, ok)
	assert.Equal(t, string(LaunchSession), launched.LaunchMode)
	assert.Equal(t, "daily", launched.LaunchTarget)
	assert.Contains(t, launched.Argv, "--session daily")
	assert.Equal(t, "01RECREATED00000001", entry.NewSessionID)
	assert.Len(t, env.ms.rebinds, 1)
}

// newRebindManager builds a manager with only the recovery store wired, for
// tests driving rebindSession directly.
func newRebindManager() *Manager {
	return New(Options{
		Log:      testLogger(),
		Discover: func() ([]ctl.Instance, error) { return nil, nil },
		Store:    newMemStore(),
	})
}

func TestRebindSessionAcks(t *testing.T) {
	t.Parallel()

	t.Run("merged_ledger_prunes_to_bound", func(t *testing.T) {
		m := newRebindManager()
		m.mu.Lock()
		for i := range maxDialogAcksPerSession + 10 {
			m.dialogAcks[dialogAckKey{"01OLD", 7, uint64(i + 1)}] = int64(1_000 + i)
		}
		for i := range maxDialogAcksPerSession - 5 {
			m.dialogAcks[dialogAckKey{"01NEW", 9, uint64(i + 1)}] = int64(5_000 + i)
		}
		m.turnAcks["01OLD"] = 900
		m.mu.Unlock()

		require.NoError(t, m.rebindSession(t.Context(), "01OLD", "01NEW"))

		m.mu.Lock()
		defer m.mu.Unlock()
		assert.Len(t, m.dialogAcks, maxDialogAcksPerSession)
		_, kept := m.dialogAcks[dialogAckKey{"01NEW", 9, 1}]
		assert.True(t, kept) // the session's own acks all survive
		_, kept = m.dialogAcks[dialogAckKey{"01NEW", 7, 60}]
		assert.True(t, kept) // the old ledger's newest join the merged set
		_, kept = m.dialogAcks[dialogAckKey{"01NEW", 7, 55}]
		assert.False(t, kept) // ...down to the bound
		_, kept = m.dialogAcks[dialogAckKey{"01NEW", 7, 1}]
		assert.False(t, kept) // the merged oldest drop
		for key := range m.dialogAcks {
			assert.Equal(t, "01NEW", key.sessionID)
		}
		assert.Equal(t, int64(1_059), m.dialogAcks[dialogAckKey{"01NEW", 7, 60}]) // the stamp moves with the key
		assert.Equal(t, int64(900), m.turnAcks["01NEW"])
		assert.NotContains(t, m.turnAcks, "01OLD")
	})

	t.Run("repeated_rebinds_stay_bounded", func(t *testing.T) {
		m := newRebindManager()
		for step, pair := range [][2]string{{"01A", "01B"}, {"01B", "01C"}, {"01C", "01D"}} {
			m.mu.Lock()
			for i := range maxDialogAcksPerSession {
				at := int64(step*2*maxDialogAcksPerSession + i)
				m.dialogAcks[dialogAckKey{pair[0], 7, uint64(i + 1)}] = at
				m.dialogAcks[dialogAckKey{pair[1], 8, uint64(i + 101)}] = at + 1
			}
			m.mu.Unlock()
			require.NoError(t, m.rebindSession(t.Context(), pair[0], pair[1]))

			// each hop merges two full ledgers, the bound must hold every time
			m.mu.Lock()
			assert.Len(t, m.dialogAcks, maxDialogAcksPerSession)
			for key := range m.dialogAcks {
				assert.Equal(t, pair[1], key.sessionID)
			}
			m.mu.Unlock()
		}
	})
}

func TestRebindSessionGroups(t *testing.T) {
	t.Parallel()

	t.Run("ungrouped_old_drops_new_group", func(t *testing.T) {
		m := newRebindManager()
		m.mu.Lock()
		m.addGroupLocked(Group{ID: "grp_1", Color: 2, Members: []string{"01NEW", "01P"}})
		m.mu.Unlock()

		require.NoError(t, m.rebindSession(t.Context(), "01OLD", "01NEW"))

		m.mu.Lock()
		assert.Empty(t, m.groupOf["01NEW"])
		m.mu.Unlock()
		g, ok := m.Group("grp_1")
		require.True(t, ok)
		assert.Equal(t, []string{"01P"}, g.Members)
	})

	t.Run("old_group_moves_onto_new", func(t *testing.T) {
		m := newRebindManager()
		m.mu.Lock()
		m.addGroupLocked(Group{ID: "grp_1", Color: 2, Members: []string{"01OLD", "01P"}})
		m.mu.Unlock()

		require.NoError(t, m.rebindSession(t.Context(), "01OLD", "01NEW"))

		m.mu.Lock()
		assert.Equal(t, "grp_1", m.groupOf["01NEW"])
		assert.Empty(t, m.groupOf["01OLD"])
		m.mu.Unlock()
		g, ok := m.Group("grp_1")
		require.True(t, ok)
		assert.ElementsMatch(t, []string{"01NEW", "01P"}, g.Members)
	})

	t.Run("same_group_moves_once", func(t *testing.T) {
		m := newRebindManager()
		m.mu.Lock()
		m.addGroupLocked(Group{ID: "grp_1", Color: 2, Members: []string{"01OLD", "01NEW", "01P"}})
		m.mu.Unlock()

		require.NoError(t, m.rebindSession(t.Context(), "01OLD", "01NEW"))

		m.mu.Lock()
		assert.Equal(t, "grp_1", m.groupOf["01NEW"])
		m.mu.Unlock()
		g, ok := m.Group("grp_1")
		require.True(t, ok)
		assert.ElementsMatch(t, []string{"01NEW", "01P"}, g.Members)
	})
}

// TestRecoveryIntegration resumes a real ajent session across a simulated
// machine death: the first fleet launches it, the child is killed with the
// fleet stopped, and the second fleet detects the loss, resumes it under its
// own session id with the stored launch options and settles.
func TestRecoveryIntegration(t *testing.T) {
	// not parallel: the real child resolves AJENT_HOME itself
	bin := os.Getenv(integrationBin)
	if bin == "" {
		t.Skipf("set %s to a built ajent binary to run the recovery integration test", integrationBin)
	}
	// not parallel: the real child resolves AJENT_HOME itself, so the env
	// must stay pinned to this test's home
	home := testutil.IsolateHome(t)
	require.NoError(t, os.WriteFile(filepath.Join(home, "models.json"), []byte(integrationModels), 0o600))
	ws := filepath.Join(home, "workspace")
	require.NoError(t, os.MkdirAll(ws, 0o700))
	ms := newMemStore()
	newFleet := func(t *testing.T) *Manager {
		t.Helper()
		m := New(Options{
			Log:           testLogger(),
			Discover:      discoverAt(home),
			SavedSessions: savedAt(home),
			PollInterval:  testPoll,
			BackoffBase:   testBackoff,
			BackoffMax:    testBackoffHi,
			AjentBin:      bin,
			ChildrenDir:   filepath.Join(home, "children"),
			Store:         ms,
			LaunchWait:    15 * time.Second,
			AwaitPoll:     testPoll,
			ExitGrace:     2 * time.Second,
			TermGrace:     time.Second,
		})
		m.Start(t.Context())
		t.Cleanup(m.Stop)
		return m
	}

	first := newFleet(t)
	res, err := first.Launch(t.Context(), LaunchRequest{
		Workspace: ws, Mode: LaunchSession, Target: "recovery-it", Model: "testprov/test-model",
	})
	require.NoError(t, err)
	t.Cleanup(func() { _ = signalGroup(res.PID, syscall.SIGTERM) })
	require.Eventually(t, func() bool {
		st, ok := rowFor(first.Sessions(), res.SessionID)
		return ok && st.State == ChildOnline
	}, 15*time.Second, testPoll)

	// the service stops, the child outlives it, then the machine dies
	first.Stop()
	require.False(t, pidGone(res.PID))
	first.mu.Lock()
	cp := first.children[res.PID]
	first.mu.Unlock()
	require.NotNil(t, cp)
	require.NoError(t, signalGroup(res.PID, syscall.SIGKILL))
	require.Eventually(t, func() bool { return pidGone(res.PID) }, 10*time.Second, testPoll)
	// this process still reaps the kill, a real crash leaves the row unreeaped
	require.Eventually(t, func() bool { return reaped(cp) }, 10*time.Second, testPoll)
	row := childRowOf(t, ms, res.SessionID)
	row.ExitedAt, row.ExitCode, row.ExitNote, row.LogTail = time.Time{}, nil, "", ""
	require.NoError(t, ms.UpdateChild(t.Context(), row))

	second := newFleet(t)
	reply := second.Recovery()
	require.Equal(t, RecoveryStatePending, reply.State)
	require.Len(t, reply.Entries, 1)
	entry := reply.Entries[0]
	assert.Equal(t, res.SessionID, entry.SessionID)
	assert.True(t, entry.Resumable)
	assert.Equal(t, "testprov/test-model", entry.Model)
	assert.Equal(t, string(LaunchSession), entry.LaunchMode)

	_, err = second.ResumeRecovery(t.Context(), nil)
	require.NoError(t, err)
	entry = waitStatus(t, second, res.SessionID, RecoveryStatusResumed)
	assert.Empty(t, entry.NewSessionID)
	waitState(t, second, RecoveryStateResumed)
	assert.Empty(t, second.RecoveryState()) // the gate opens
	// the killed writer's record lists as a twin until ajent's staleness grace
	// passes, so any online row holding swarm's seat proves the resume
	require.Eventually(t, func() bool {
		for _, st := range second.Sessions() {
			if st.SessionID == res.SessionID && st.State == ChildOnline && st.SeatOurs {
				return true
			}
		}
		return false
	}, 15*time.Second, testPoll)
	// the relaunched row sits beside the lost one, same session, resume mode
	var launched ChildRecord
	rows, err := ms.Children(t.Context())
	require.NoError(t, err)
	for _, row := range rows {
		if row.SessionID == res.SessionID && row.LaunchMode == string(LaunchResume) {
			launched = row
		}
	}
	require.NotZero(t, launched.ID)
	assert.NotEqual(t, res.PID, launched.PID)
	assert.Equal(t, res.SessionID, launched.LaunchTarget)
	assert.Equal(t, "testprov/test-model", launched.Model)
	t.Cleanup(func() { _ = signalGroup(launched.PID, syscall.SIGTERM) })
}

func TestRecoveryWithoutLoss(t *testing.T) {
	t.Parallel()
	// no lost sessions in the store, so chains fail their dead endpoints
	// after the grace and recovery stays clear
	home := testutil.IsolateDir(t)
	parent := chainPersistStub(t, home, "01PARENTSESSION00000A", "parent.jsonl",
		prompt(t, "01U1", "", "first question"))
	child := chainPersistStub(t, home, "01CHILDSESSION00000B", "child.jsonl")

	m := startChainFleetAt(t, chainFleetConfig{store: newMemStore(), grace: 250 * time.Millisecond}, home)
	waitForState(t, m, parent.SessionID(), ChildOnline)
	waitForState(t, m, child.SessionID(), ChildOnline)
	ch, err := m.CreateChain(t.Context(), parent.SessionID(), child.SessionID(),
		ChainParams{ChildPrompt: "continue", FinalPrompt: "wrap up", PendingID: "pd1"})
	require.NoError(t, err)
	parent.RemoveRegistry()
	waitChainState(t, m, ch.ID, ChainFailed)
	assert.Empty(t, m.RecoveryState())
	assert.Empty(t, m.Recovery().Entries)
}
