package fleet

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/jentfoo/ajent/pkg/session"
)

// ent builds one transcript entry for tip and paging tests.
func ent(id, parent string, ts int64) session.Entry {
	return session.Entry{ID: id, ParentID: parent, Type: session.TypeMessage, TS: ts}
}

// cur builds one rewind cursor entry, ajent's chain marker.
func cur(id, parent string, ts int64) session.Entry {
	return session.Entry{ID: id, ParentID: parent, Type: session.TypeHead, TS: ts}
}

func TestTranscript(t *testing.T) {
	t.Parallel()

	t.Run("recorded_tip", func(t *testing.T) {
		tests := []struct {
			name    string
			entries []session.Entry
			want    string
		}{
			{"empty", nil, ""},
			{"clean_chain", []session.Entry{
				ent("a", "", 1), ent("b", "a", 2), ent("c", "b", 3),
			}, "c"},
			{"rewind_abandoned_fork", []session.Entry{
				ent("a", "", 1), ent("b", "a", 2),
				ent("fork", "b", 3), // abandoned by a rewind, its leaf ages on
				ent("live", "b", 9), // the branch that kept appending, still the tail
			}, "live"},
			// a leaf newer than the tail names a fork resume abandons: concurrent
			// writers hold independent clocks, so file order alone decides
			{"newer_fork_not_tip", []session.Entry{
				ent("root", "", 1),
				ent("fork", "root", 9),
				ent("main", "root", 5),
			}, "main"},
			{"equal_ts_tail_wins", []session.Entry{
				ent("root", "", 1),
				ent("01AAA", "root", 5), ent("01BBB", "root", 5),
			}, "01BBB"},
			{"cycle_serves_tail", []session.Entry{
				ent("a", "b", 1), ent("b", "a", 2),
			}, "b"},
			// ajent's resolveHead rule: a trailing cursor resolves to its parent,
			// matching what resume continues from
			{"trailing_cursor_names_parent", []session.Entry{
				ent("a", "", 1), ent("b", "a", 2), cur("c", "a", 3),
			}, "a"},
			{"trailing_new_root_cursor", []session.Entry{
				ent("a", "", 1), ent("b", "a", 2), cur("c", "", 3),
			}, ""},
			{"trailing_cursor_unknown_parent", []session.Entry{
				ent("a", "", 1), cur("k", "ghost", 2),
			}, "ghost"},
			{"mid_chain_cursor", []session.Entry{
				ent("a", "", 1), ent("b", "a", 2),
				cur("k", "a", 3), // the rewind marker, content landed after
				ent("d", "a", 4),
			}, "d"},
		}
		for _, tt := range tests {
			t.Run(tt.name, func(t *testing.T) {
				assert.Equal(t, tt.want, recordedTip(tt.entries))
			})
		}
	})

	t.Run("recorded_tip_over_written_file", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "transcript.jsonl")
		now := time.Now().UnixMilli()
		rows := []session.Entry{
			ent("a", "", now), ent("b", "a", now+1),
			ent("fork", "b", now+2), // abandoned by a rewind, its leaf ages on
			ent("live", "b", now+8), // the branch that kept appending, still the tail
		}

		t.Run("empty_file_yields_no_branch", func(t *testing.T) {
			require.NoError(t, os.WriteFile(path, nil, 0o600))
			entries, _, err := session.Read(path)
			require.NoError(t, err)
			assert.Empty(t, recordedTip(entries))
		})

		t.Run("fork_loses_to_tail", func(t *testing.T) {
			writeTranscriptFixture(t, path, rows...)
			entries, _, err := session.Read(path)
			require.NoError(t, err)
			assert.Equal(t, "live", recordedTip(entries))
		})

		// the head ajent recovers at resume is the contract the tip serves, so
		// both answers must stay identical over writer-produced files
		t.Run("tip_matches_resume_head", func(t *testing.T) {
			writeTranscriptFixture(t, path,
				ent("a", "", now), ent("fork", "a", now+9), ent("tail", "a", now+3))
			entries, _, err := session.Read(path)
			require.NoError(t, err)
			w, err := session.Open(path)
			require.NoError(t, err)
			t.Cleanup(func() { _ = w.Close() })
			assert.Equal(t, "tail", recordedTip(entries))
			assert.Equal(t, w.Head(), recordedTip(entries))
		})

		t.Run("resume_head_after_rewind", func(t *testing.T) {
			writeTranscriptFixture(t, path,
				ent("a", "", now), ent("b", "a", now+1), cur("c", "a", now+2))
			entries, _, err := session.Read(path)
			require.NoError(t, err)
			w, err := session.Open(path)
			require.NoError(t, err)
			t.Cleanup(func() { _ = w.Close() })
			assert.Equal(t, "a", recordedTip(entries))
			assert.Equal(t, w.Head(), recordedTip(entries))
		})

		t.Run("torn_tail_skipped", func(t *testing.T) {
			writeTranscriptFixture(t, path, rows...)
			f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o600)
			require.NoError(t, err)
			_, err = f.WriteString(`{"id":"torn"`) // no trailing newline
			require.NoError(t, err)
			_ = f.Close()
			entries, _, err := session.Read(path)
			require.NoError(t, err)
			require.Len(t, entries, 4)
			assert.Equal(t, "live", recordedTip(entries))
		})
	})

	t.Run("page_branch", func(t *testing.T) {
		branch := chain(5)
		tests := []struct {
			name       string
			before     string
			limit      int
			wantIDs    []string
			wantCursor string
		}{
			{"newest_window", "", 3, []string{"e2", "e3", "e4"}, "e2"},
			{"before_cursor", "e2", 2, []string{"e0", "e1"}, ""},
			{"whole_history", "", 100, []string{"e0", "e1", "e2", "e3", "e4"}, ""},
			{"limit_clamps_to_one", "e4", 0, []string{"e3"}, "e3"},
			{"unknown_cursor", "nope", 3, []string{}, ""},
			{"older_than_head", "e4", 2, []string{"e2", "e3"}, "e2"},
		}
		for _, tt := range tests {
			t.Run(tt.name, func(t *testing.T) {
				page, cursor := pageBranch(branch, tt.before, tt.limit)
				got := make([]string, 0, len(page))
				for _, e := range page {
					got = append(got, e.ID)
				}
				assert.Equal(t, tt.wantIDs, got)
				assert.Equal(t, tt.wantCursor, cursor)
			})
		}
	})

	t.Run("page_branch_bytes_bound", func(t *testing.T) {
		huge := ent("huge", "e1", 3)
		huge.Data = json.RawMessage(`"` + strings.Repeat("x", initMaxBytes+1) + `"`)
		branch := append(chain(2), huge) // the walk starts at the newest entry

		page, cursor := pageBranch(branch, "", 10)
		require.Len(t, page, 1) // the big entry fills the byte budget alone
		assert.Equal(t, "huge", page[0].ID)
		assert.Equal(t, "huge", cursor)
	})

	t.Run("find_saved_row", func(t *testing.T) {
		rows := []session.Listed{
			{Info: session.Info{Path: "/w1/alpha", ID: "01AAAA", Name: "alpha"}, Workspace: "/w1"},
			{Info: session.Info{Path: "/w2/shared", ID: "01AABB", Name: "shared"}, Workspace: "/w2"},
			{Info: session.Info{Path: "/w3/plain", ID: "01CCCC"}, Workspace: "/w3"},
			{Info: session.Info{Path: "/w4/shared", ID: "01DDDD", Name: "shared"}, Workspace: "/w4"},
		}
		tests := []struct {
			name      string
			rows      []session.Listed
			target    string
			wantPath  string
			wantError error
		}{
			{"exact_id", rows, "01CCCC", "/w3/plain", nil},
			{"unique_prefix", rows, "01AAB", "/w2/shared", nil},
			{"name_case_insensitive", rows, "ALPHA", "/w1/alpha", nil},
			{"ambiguous_name", rows, "shared", "", ErrAmbiguousSaved},
			{"miss", rows, "zzz", "", errNoSavedMatch},
			{"ambiguous_id_prefixes", rows, "01AA", "", ErrAmbiguousSaved},
			// a name typed deliberately wins even when it spells another row's id
			{"name_beats_id", []session.Listed{
				{Info: session.Info{Path: "/w9/lookalike", ID: "alpha"}},
				{Info: session.Info{Path: "/w8/named", ID: "01EEEE", Name: "alpha"}},
			}, "alpha", "/w8/named", nil},
			// the name stage answers first, so its ambiguity stands
			{"ambiguous_name_beats_id", []session.Listed{
				{Info: session.Info{Path: "/w7/plain", ID: "match"}},
				{Info: session.Info{Path: "/w6/one", ID: "01A", Name: "match"}},
				{Info: session.Info{Path: "/w5/two", ID: "01B", Name: "match"}},
			}, "match", "", ErrAmbiguousSaved},
			// a full id that still prefixes another row's id is ambiguous, like ajent
			{"prefix_collision_is_ambiguous", []session.Listed{
				{Info: session.Info{Path: "/w3/short", ID: "01AB"}},
				{Info: session.Info{Path: "/w3/long", ID: "01ABCD"}},
			}, "01AB", "", ErrAmbiguousSaved},
		}
		for _, tt := range tests {
			t.Run(tt.name, func(t *testing.T) {
				row, err := findSavedRow(tt.rows, tt.target)
				if tt.wantError != nil {
					require.ErrorIs(t, err, tt.wantError)
					return
				}
				require.NoError(t, err)
				assert.Equal(t, tt.wantPath, row.Path)
			})
		}
	})
}

// savedListingStub answers a fixed listing, the injected twin of the session
// store scan so listing tests never touch one.
func savedListingStub(rows []session.Listed) func() ([]session.Listed, error) {
	return func() ([]session.Listed, error) { return rows, nil }
}

func TestSavedSessions(t *testing.T) {
	t.Parallel()

	const sid = "01SAVEDPREFIX00000001"
	listing := []session.Listed{{Info: session.Info{ID: sid, Path: "/h/sessions/w/saved.jsonl"}}}
	base := time.Now()
	tests := []struct {
		name     string
		children []ChildRecord
		want     string
	}{
		{"newest_prefix_wins", []ChildRecord{
			{PID: 101, SessionID: sid, CommandPrefix: "old", StartedAt: base.Add(-time.Minute)},
			{PID: 102, SessionID: sid, CommandPrefix: "mid", StartedAt: base},
			{PID: 103, SessionID: sid, CommandPrefix: "new", StartedAt: base.Add(time.Minute)},
		}, "new"},
		{"newest_empty_prefix_wins", []ChildRecord{
			{PID: 101, SessionID: sid, CommandPrefix: "uv run", StartedAt: base},
			{PID: 102, SessionID: sid, StartedAt: base.Add(time.Minute)},
		}, ""},
		{"same_instant_newer_id_wins", []ChildRecord{
			{ID: 7, PID: 101, SessionID: sid, CommandPrefix: "older row", StartedAt: base},
			{ID: 9, PID: 102, SessionID: sid, CommandPrefix: "newer row", StartedAt: base},
		}, "newer row"},
		{"sessionless_child_names_nothing", []ChildRecord{
			{PID: 101, CommandPrefix: "uv run", StartedAt: base},
		}, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			m := New(Options{Log: testLogger(), SavedSessions: savedListingStub(listing), Store: newMemStore(), Discover: noLive})
			for _, rec := range tt.children {
				seedChild(m, rec)
			}

			rows, err := m.SavedSessions()
			require.NoError(t, err)
			require.Len(t, rows, 1)
			assert.Equal(t, tt.want, rows[0].CommandPrefix)
		})
	}
}

func TestLaunchNewer(t *testing.T) {
	t.Parallel()

	at := time.Now()
	tests := []struct {
		name string
		rec  ChildRecord
		cur  ChildRecord
		want bool
	}{
		{"newer_start_time", ChildRecord{StartedAt: at.Add(time.Minute)}, ChildRecord{StartedAt: at}, true},
		{"older_start_time", ChildRecord{StartedAt: at}, ChildRecord{StartedAt: at.Add(time.Minute)}, false},
		{"same_time_higher_id", ChildRecord{StartedAt: at, ID: 9}, ChildRecord{StartedAt: at, ID: 7}, true},
		{"same_time_lower_id", ChildRecord{StartedAt: at, ID: 7}, ChildRecord{StartedAt: at, ID: 9}, false},
		{"idless_rows_break_by_pid", ChildRecord{StartedAt: at, PID: 200}, ChildRecord{StartedAt: at, PID: 100}, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			assert.Equal(t, tt.want, launchNewer(tt.rec, tt.cur))
		})
	}
}

func writeTranscriptFixture(t *testing.T, path string, entries ...session.Entry) {
	t.Helper()
	var buf []byte
	for _, e := range entries {
		line, err := json.Marshal(e)
		require.NoError(t, err)
		buf = append(buf, line...)
		buf = append(buf, '\n')
	}
	require.NoError(t, os.WriteFile(path, buf, 0o600))
}

func chain(n int) []session.Entry {
	out := make([]session.Entry, 0, n)
	for i := range n {
		parent := ""
		if i > 0 {
			parent = "e" + strconv.Itoa(i-1)
		}
		out = append(out, ent("e"+strconv.Itoa(i), parent, int64(100+i)))
	}
	return out
}
