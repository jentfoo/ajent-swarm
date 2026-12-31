package api

import (
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/crypto/bcrypt"

	"github.com/jentfoo/ajent-swarm/pkg/auth"
	"github.com/jentfoo/ajent-swarm/pkg/fleet"
	"github.com/jentfoo/ajent-swarm/pkg/store"
	"github.com/jentfoo/ajent-swarm/pkg/testutil"
	"github.com/jentfoo/ajent/pkg/ctl"
	"github.com/jentfoo/ajent/pkg/session"
)

// newLaunchAPI serves the launch endpoints over a temp ajent home, returning
// the server, an authenticated client and the home for fixtures. Each tune
// hook completes the fleet options before the manager starts: the stub-child
// cases wire their launch harness through it.
func newLaunchAPI(t *testing.T, tune ...func(*fleet.Options, string)) (*httptest.Server, *http.Client, string) {
	t.Helper()
	home := testutil.IsolateHome(t)

	st, err := store.Open(filepath.Join(t.TempDir(), store.FileName))
	require.NoError(t, err)
	t.Cleanup(func() { _ = st.Close() })

	svc, err := auth.NewService(st, auth.WithBcryptCost(bcrypt.MinCost))
	require.NoError(t, err)
	require.NoError(t, svc.EnsureUser(t.Context(), "jent"))

	opts := fleet.Options{
		Log:          testLogger(),
		PollInterval: 10 * time.Millisecond,
		Discover:     func() ([]ctl.Instance, error) { return nil, nil },
		Store:        apiStore{st: st},
	}
	for _, fn := range tune {
		fn(&opts, home)
	}
	mgr := fleet.New(opts)
	mgr.Start(t.Context())
	t.Cleanup(mgr.Stop)

	server := httptest.NewServer(Handler(Config{Auth: svc, Fleet: mgr, Log: testLogger()}))
	t.Cleanup(server.Close)

	jar, err := cookiejar.New(nil)
	require.NoError(t, err)
	client := &http.Client{Jar: jar}
	bootstrapAndLogin(t, client, server.URL)
	return server, client, home
}

type savedFixture struct {
	namedID  string
	plainID  string
	rewindID string
}

// stubLaunchScript stands in for the ajent binary. It sources its per-launch
// config from beside itself: serve mode publishes the registry record at
// once, any other mode keeps running without ever serving.
const stubLaunchScript = `#!/bin/sh
. '%s'
if [ "$STUB_MODE" = "serve" ]; then
  printf '{"sessionID":"%%s","socket":"%%s","pid":%%d,"token":"stubtok","startedAt":1}' \
    "$STUB_SESSION" "$STUB_SOCKET" "$$" > "$STUB_RECORD"
fi
exec sleep 300
`

// stubLaunchRecord names the registry record the stub's serve mode publishes,
// the file the harness discovery reads.
func stubLaunchRecord(home string) string {
	return filepath.Join(home, "control", "stub.json")
}

// writeStubEnv writes the stub's per-launch config beside its binary, the
// file the script sources at exec.
func writeStubEnv(t *testing.T, home string, kv map[string]string) {
	t.Helper()
	var buf strings.Builder
	for _, k := range slices.Sorted(maps.Keys(kv)) {
		buf.WriteString(k + "='" + kv[k] + "'\n")
	}
	require.NoError(t, os.WriteFile(filepath.Join(home, "bin", "stub-env.sh"), []byte(buf.String()), 0o600))
}

// launchWorkspaceDir lays down the workspace directory every launch validates.
func launchWorkspaceDir(t *testing.T, home string) string {
	t.Helper()
	ws := filepath.Join(home, "workspace")
	require.NoError(t, os.MkdirAll(ws, 0o700))
	return ws
}

// launchStubTune wires the stub ajent binary into the fleet options: launches
// spawn real children whose registry record the discovery reads. wait is the
// spawn-to-socket deadline, short to pend a quiet child out, generous so a
// serving one lands within it even on a loaded runner.
func launchStubTune(t *testing.T, wait time.Duration) func(*fleet.Options, string) {
	t.Helper()
	return func(o *fleet.Options, home string) {
		record := stubLaunchRecord(home)
		require.NoError(t, os.MkdirAll(filepath.Dir(record), 0o700))
		o.Discover = func() ([]ctl.Instance, error) {
			raw, err := os.ReadFile(record)
			if err != nil {
				return nil, nil // the stub has not served yet
			}
			var inst ctl.Instance
			if err := json.Unmarshal(raw, &inst); err != nil {
				return nil, nil
			}
			return []ctl.Instance{inst}, nil
		}

		// the rename keeps an exec racing the write off a torn file and off the
		// overlayfs copy-up ETXTBSY (golang/go#22487)
		bin := filepath.Join(home, "bin", "stub-ajent")
		cfg := filepath.Join(home, "bin", "stub-env.sh")
		require.NoError(t, os.MkdirAll(filepath.Dir(bin), 0o700))
		require.NoError(t, os.WriteFile(bin+".new", []byte(fmt.Sprintf(stubLaunchScript, cfg)), 0o755))
		require.NoError(t, os.Rename(bin+".new", bin))
		// an exec racing this close can read the inode's write count as still held
		// (kernel fput runs via task_work, golang/go#22487): settle before launches
		time.Sleep(50 * time.Millisecond)

		o.AjentBin = bin
		o.ChildrenDir = filepath.Join(home, "children")
		o.KillOnExit = true // the stubbed children sleep, so Stop takes them down
		o.LaunchWait = wait
		o.AwaitPoll = 5 * time.Millisecond
	}
}

// savedSessEntry builds one session header entry for saved fixtures.
func savedSessEntry(t *testing.T, id, name, home string, ts int64) session.Entry {
	t.Helper()
	raw, err := json.Marshal(map[string]any{
		"version": 1, "cwd": home, "workspace": "/repo", "name": name,
	})
	require.NoError(t, err)
	return session.Entry{ID: id, Type: session.TypeSession, TS: ts, Data: raw}
}

// savedMsgEntry builds one user text message entry for saved fixtures.
func savedMsgEntry(t *testing.T, id, parent, text string, ts int64) session.Entry {
	t.Helper()
	raw, err := json.Marshal(map[string]any{
		"message": map[string]any{
			"role":    "user",
			"content": []any{map[string]any{"type": "text", "data": map[string]any{"text": text}}},
		},
	})
	require.NoError(t, err)
	return session.Entry{ID: id, ParentID: parent, Type: session.TypeMessage, TS: ts, Data: raw}
}

// writeSavedTranscript appends one line per entry, the JSONL shape ajent
// records, then pins the mtime to the newest entry stamp: the listing's
// later-of-stamp-or-mtime rule must read the stamps alone, since a CI stall
// can land several writes in one coarse mtime tick ahead of them all.
func writeSavedTranscript(t *testing.T, path string, entries ...session.Entry) {
	t.Helper()
	var buf []byte
	var newest int64
	for _, e := range entries {
		line, err := json.Marshal(e)
		require.NoError(t, err)
		buf = append(buf, line...)
		buf = append(buf, '\n')
		if e.TS > newest {
			newest = e.TS
		}
	}
	require.NoError(t, os.WriteFile(path, buf, 0o600))
	at := time.UnixMilli(newest)
	require.NoError(t, os.Chtimes(path, at, at))
}

// writeSavedFixtures lays down three transcripts: a named one holding an
// abandoned fork the tip derivation must skip, a bare unnamed one, and one
// whose last write is a rewind cursor.
func writeSavedFixtures(t *testing.T, home string) savedFixture {
	t.Helper()
	now := time.Now().UnixMilli()
	dir := filepath.Join(home, "sessions", "proj")
	require.NoError(t, os.MkdirAll(dir, 0o700))
	fix := savedFixture{
		namedID:  "01SAVEDNAMED00000001",
		plainID:  "01SAVEDPLAIN0000001",
		rewindID: "01SAVEDREWIND0000001",
	}

	write := func(name string, entries ...session.Entry) {
		writeSavedTranscript(t, filepath.Join(dir, name), entries...)
	}
	write("named.jsonl",
		savedSessEntry(t, fix.namedID, "deploy-job", home, now),
		savedMsgEntry(t, "m1", fix.namedID, "ship it", now+1),
		savedMsgEntry(t, "fork", "m1", "abandoned", now+2),
		savedMsgEntry(t, "tip", "m1", "kept", now+5),
	)
	write("plain.jsonl", savedSessEntry(t, fix.plainID, "", home, now))
	// ends on a rewind cursor: resume rebuilds r1's chain, the abandoned fork stays off
	write("rewound.jsonl",
		savedSessEntry(t, fix.rewindID, "rewound-job", home, now),
		savedMsgEntry(t, "r1", fix.rewindID, "first try", now+1),
		savedMsgEntry(t, "a2", "r1", "kept answer", now+2),
		session.Entry{ID: "rc", ParentID: "r1", Type: session.TypeHead, TS: now + 3},
	)
	return fix
}

func TestLaunchHandlers(t *testing.T) {
	t.Run("saved_sessions_listing", func(t *testing.T) {
		server, client, home := newLaunchAPI(t)
		fix := writeSavedFixtures(t, home)

		code, rows := callJSON[[]fleet.SavedSession](t, client, server.URL, http.MethodGet, "/api/saved-sessions", nil)
		require.Equal(t, http.StatusOK, code)
		require.Len(t, rows, 3)

		// most recently used first, the named session has the newer entries
		assert.Equal(t, fix.namedID, rows[0].ID)
		assert.Equal(t, "deploy-job", rows[0].Name)
		assert.Equal(t, "deploy-job", rows[0].Target)
		assert.Equal(t, "/repo", rows[0].Workspace)
		assert.Equal(t, 2, rows[0].Messages) // the fork's message stays out of the branch
		assert.Equal(t, "ship it", rows[0].First)
		assert.False(t, rows[0].Blocked)
		assert.False(t, rows[0].Live)

		// the rewound row counts what resume would rebuild: r1 only, a2 and the
		// cursor stay off the branch
		assert.Equal(t, fix.rewindID, rows[1].ID)
		assert.Equal(t, "rewound-job", rows[1].Name)
		assert.Equal(t, 1, rows[1].Messages)
		assert.Equal(t, "first try", rows[1].First)

		assert.Equal(t, fix.plainID, rows[2].ID)
		assert.Equal(t, fix.plainID, rows[2].Target) // unnamed rows resume by id
	})

	t.Run("saved_entries_pages", func(t *testing.T) {
		server, client, home := newLaunchAPI(t)
		fix := writeSavedFixtures(t, home)

		t.Run("branch_under_derived_tip", func(t *testing.T) {
			code, page := callJSON[fleet.SavedEntriesPage](t, client, server.URL,
				http.MethodGet, "/api/saved-sessions/"+fix.namedID+"/entries", nil)
			require.Equal(t, http.StatusOK, code)
			assert.Equal(t, "tip", page.Head) // the abandoned fork loses to the file tail
			assert.Equal(t, []string{fix.namedID, "m1", "tip"}, entryIDs(page.Entries))
			assert.Empty(t, page.Cursor) // the whole branch fit
		})

		t.Run("cursor_pages_older_entries", func(t *testing.T) {
			code, older := callJSON[fleet.SavedEntriesPage](t, client, server.URL,
				http.MethodGet, "/api/saved-sessions/"+fix.namedID+"/entries?before=m1&limit=1", nil)
			require.Equal(t, http.StatusOK, code)
			assert.Equal(t, []string{fix.namedID}, entryIDs(older.Entries))
			assert.Empty(t, older.Cursor)
		})

		t.Run("name_target_resolves", func(t *testing.T) {
			code, byName := callJSON[fleet.SavedEntriesPage](t, client, server.URL,
				http.MethodGet, "/api/saved-sessions/deploy-job/entries", nil)
			require.Equal(t, http.StatusOK, code)
			assert.Equal(t, "tip", byName.Head)
		})

		t.Run("trailing_cursor_matches_listing", func(t *testing.T) {
			code, page := callJSON[fleet.SavedEntriesPage](t, client, server.URL,
				http.MethodGet, "/api/saved-sessions/"+fix.rewindID+"/entries", nil)
			require.Equal(t, http.StatusOK, code)
			assert.Equal(t, "r1", page.Head) // the cursor resolves to its parent, as resume does
			assert.Equal(t, []string{fix.rewindID, "r1"}, entryIDs(page.Entries))
			for _, e := range page.Entries {
				assert.NotEqual(t, session.TypeHead, e.Type) // no marker row to render unknown
			}
		})

		t.Run("unknown_target_is_404", func(t *testing.T) {
			code, _ := callJSON[fleet.SavedEntriesPage](t, client, server.URL,
				http.MethodGet, "/api/saved-sessions/01NOPE/entries", nil)
			assert.Equal(t, http.StatusNotFound, code)
		})
	})

	// a transcript holding a leaf stamped newer than its tail, the shape a
	// concurrent writer leaves: the saved view must show the branch the
	// listing counts and resume continues from, never the newest leaf
	t.Run("saved_entries_follow_resume_branch", func(t *testing.T) {
		server, client, home := newLaunchAPI(t)
		dir := filepath.Join(home, "sessions", "proj")
		require.NoError(t, os.MkdirAll(dir, 0o700))
		now := time.Now().UnixMilli()
		id := "01SAVEDFORK00000001"
		writeSavedTranscript(t, filepath.Join(dir, "forked.jsonl"),
			savedSessEntry(t, id, "forked-job", home, now),
			savedMsgEntry(t, "m1", id, "start here", now+1),
			savedMsgEntry(t, "stray", "m1", "newer leaf", now+9),
			savedMsgEntry(t, "tail", "m1", "tail text", now+2),
		)

		// the listing counts the tail's branch: two messages, m1 first
		code, rows := callJSON[[]fleet.SavedSession](t, client, server.URL,
			http.MethodGet, "/api/saved-sessions", nil)
		require.Equal(t, http.StatusOK, code)
		require.Len(t, rows, 1)
		assert.Equal(t, 2, rows[0].Messages)
		assert.Equal(t, "start here", rows[0].First)

		// saved entries show that same branch under the same tip
		code, page := callJSON[fleet.SavedEntriesPage](t, client, server.URL,
			http.MethodGet, "/api/saved-sessions/"+id+"/entries", nil)
		require.Equal(t, http.StatusOK, code)
		assert.Equal(t, "tail", page.Head)
		assert.Equal(t, []string{id, "m1", "tail"}, entryIDs(page.Entries))
	})

	t.Run("saved_entries_refuse_blocked_format", func(t *testing.T) {
		server, client, home := newLaunchAPI(t)
		dir := filepath.Join(home, "sessions", "proj")
		require.NoError(t, os.MkdirAll(dir, 0o700))
		raw, err := json.Marshal(map[string]any{"version": 99, "workspace": "/repo"})
		require.NoError(t, err)
		entry := session.Entry{ID: "01BLOCKED0000000001", Type: session.TypeSession, TS: 1, Data: raw}
		line, err := json.Marshal(entry)
		require.NoError(t, err)
		require.NoError(t, os.WriteFile(filepath.Join(dir, "blocked.jsonl"), append(line, '\n'), 0o600))

		code, rows := callJSON[[]fleet.SavedSession](t, client, server.URL, http.MethodGet, "/api/saved-sessions", nil)
		require.Equal(t, http.StatusOK, code)
		require.Len(t, rows, 1)
		assert.True(t, rows[0].Blocked)

		code, _ = callJSON[fleet.SavedEntriesPage](t, client, server.URL,
			http.MethodGet, "/api/saved-sessions/"+rows[0].ID+"/entries", nil)
		assert.Equal(t, http.StatusConflict, code)
	})

	t.Run("launch_and_stop_handlers", func(t *testing.T) {
		server, client, _ := newLaunchAPI(t)

		t.Run("invalid_launch_is_400", func(t *testing.T) {
			// refused before any process work, the fleet here has no launch
			// wiring, so nothing else could succeed either
			code, _ := callJSON[struct{}](t, client, server.URL, http.MethodPost, "/api/sessions",
				fleet.LaunchRequest{Mode: fleet.LaunchResume})
			assert.Equal(t, http.StatusBadRequest, code)
		})

		t.Run("unrecorded_resume_is_404", func(t *testing.T) {
			server, client, home := newLaunchAPI(t)
			fix := writeSavedFixtures(t, home)

			// a target the listing answers gets past the pre-check and fails on
			// the unwired fleet instead: 500, never the unrecorded 404
			code, _ := callJSON[struct{}](t, client, server.URL, http.MethodPost, "/api/sessions",
				fleet.LaunchRequest{Workspace: home, Mode: fleet.LaunchResume, Target: fix.plainID})
			assert.Equal(t, http.StatusInternalServerError, code)

			code, body := callJSON[struct {
				Error string `json:"error"`
			}](t, client, server.URL,
				http.MethodPost, "/api/sessions",
				fleet.LaunchRequest{Workspace: home, Mode: fleet.LaunchResume, Target: "01NOPE00000000000000"})
			require.Equal(t, http.StatusNotFound, code)
			assert.Equal(t, "session_not_found", body.Error)
		})

		t.Run("ambiguous_resume_is_400", func(t *testing.T) {
			server, client, home := newLaunchAPI(t)
			writeSavedFixtures(t, home)
			// a second transcript answers to the named row's name from another
			// workspace, so the name reaches two sessions
			dir := filepath.Join(home, "sessions", "elsewhere")
			require.NoError(t, os.MkdirAll(dir, 0o700))
			raw, err := json.Marshal(map[string]any{
				"version": 1, "cwd": home, "workspace": "/elsewhere", "name": "deploy-job",
			})
			require.NoError(t, err)
			line, err := json.Marshal(session.Entry{ID: "01DEPLOYTWIN00000001", Type: session.TypeSession, TS: 1, Data: raw})
			require.NoError(t, err)
			require.NoError(t, os.WriteFile(filepath.Join(dir, "twin.jsonl"), append(line, '\n'), 0o600))

			code, body := callJSON[struct {
				Error string `json:"error"`
			}](t, client, server.URL, http.MethodPost, "/api/sessions",
				fleet.LaunchRequest{Workspace: home, Mode: fleet.LaunchResume, Target: "deploy-job"})
			require.Equal(t, http.StatusBadRequest, code)
			assert.Equal(t, "invalid_request", body.Error)

			// saved entries answer the same target with the same contract
			code, _ = callJSON[struct{}](t, client, server.URL,
				http.MethodGet, "/api/saved-sessions/deploy-job/entries", nil)
			assert.Equal(t, http.StatusBadRequest, code)
		})

		t.Run("unknown_stop_is_404", func(t *testing.T) {
			code, _ := callJSON[struct{}](t, client, server.URL,
				http.MethodPost, "/api/sessions/01NOPE/stop", nil)
			assert.Equal(t, http.StatusNotFound, code)
		})

		t.Run("unknown_instance_stop_is_404", func(t *testing.T) {
			// a pid narrows the stop to one explicit instance, the twin it names
			code, _ := callJSON[struct{}](t, client, server.URL,
				http.MethodPost, "/api/sessions/01NOPE/stop", stopRequest{PID: 6501})
			assert.Equal(t, http.StatusNotFound, code)
		})
	})

	t.Run("launch_pending_responses", func(t *testing.T) {
		t.Run("still_starting_is_202", func(t *testing.T) {
			server, client, home := newLaunchAPI(t, launchStubTune(t, 250*time.Millisecond))
			ws := launchWorkspaceDir(t, home)
			// the stub keeps running without ever serving, so the launch
			// window closes on a live child
			writeStubEnv(t, home, map[string]string{"STUB_MODE": "quiet"})

			code, res := callJSON[fleet.LaunchResult](t, client, server.URL,
				http.MethodPost, "/api/sessions", fleet.LaunchRequest{Workspace: ws})
			require.Equal(t, http.StatusAccepted, code)
			assert.True(t, res.Pending) // still-starting reads as its own state, never a failure
			assert.Positive(t, res.PID) // the facts a client follows the child by
			assert.Equal(t, ws, res.Workspace)
			assert.Empty(t, res.SessionID)
		})

		t.Run("served_launch_is_200", func(t *testing.T) {
			server, client, home := newLaunchAPI(t, launchStubTune(t, 5*time.Second))
			ws := launchWorkspaceDir(t, home)
			sid := "01STUBSERVE00000001"
			writeStubEnv(t, home, map[string]string{
				"STUB_MODE":    "serve",
				"STUB_SESSION": sid,
				"STUB_SOCKET":  filepath.Join(home, "control", sid, "missing.sock"),
				"STUB_RECORD":  stubLaunchRecord(home),
			})

			code, body := callJSON[struct {
				SessionID string `json:"sessionId"`
				PID       int    `json:"pid"`
				Pending   *bool  `json:"pending"`
			}](t, client, server.URL, http.MethodPost, "/api/sessions",
				fleet.LaunchRequest{Workspace: ws})
			require.Equal(t, http.StatusOK, code)
			assert.Equal(t, sid, body.SessionID)
			assert.Positive(t, body.PID)
			assert.Nil(t, body.Pending) // a served launch never carries the pending mark
		})

		t.Run("failed_launch_is_500", func(t *testing.T) {
			// the plain harness wires no launch binary, so this launch fails
			// outright: the generic failure keeps its code
			server, client, home := newLaunchAPI(t)
			ws := launchWorkspaceDir(t, home)

			code, body := callJSON[struct {
				Error string `json:"error"`
			}](t, client, server.URL, http.MethodPost, "/api/sessions",
				fleet.LaunchRequest{Workspace: ws})
			require.Equal(t, http.StatusInternalServerError, code)
			assert.Equal(t, "launch_failed", body.Error)
		})
	})
}

func entryIDs(entries []ctl.Entry) []string {
	out := make([]string, 0, len(entries))
	for _, e := range entries {
		out = append(out, e.ID)
	}
	return out
}
