package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/crypto/bcrypt"

	"github.com/jentfoo/ajent-swarm/pkg/auth"
	"github.com/jentfoo/ajent-swarm/pkg/fleet"
	fleettest "github.com/jentfoo/ajent-swarm/pkg/fleet/fleettest"
	"github.com/jentfoo/ajent-swarm/pkg/store"
	"github.com/jentfoo/ajent-swarm/pkg/testutil"

	"github.com/jentfoo/ajent/pkg/ctl"
	"github.com/jentfoo/ajent/pkg/llm"
	"github.com/jentfoo/ajent/pkg/paths"
	"github.com/jentfoo/ajent/pkg/session"
)

// testLogger silences request logs during handler-level tests.
func testLogger() *slog.Logger {
	return slog.New(slog.DiscardHandler)
}

// newTestFleet runs a fast manager over an empty registry, so handlers see a
// live but sessionless fleet without touching AJENT_HOME. The manager's store
// is its own throwaway database, matching every other harness here.
func newTestFleet(t *testing.T) *fleet.Manager {
	t.Helper()
	mgr := fleet.New(fleet.Options{
		Log:          testLogger(),
		PollInterval: 10 * time.Millisecond,
		BackoffBase:  5 * time.Millisecond,
		BackoffMax:   50 * time.Millisecond,
		Discover:     func() ([]ctl.Instance, error) { return nil, nil },
		Store:        apiStore{st: newTestStore(t)},
	})
	mgr.Start(t.Context())
	t.Cleanup(mgr.Stop)
	return mgr
}

// newTestStore opens a throwaway database for the test's lifetime.
func newTestStore(t *testing.T) *store.Store {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), store.FileName))
	require.NoError(t, err)
	t.Cleanup(func() { _ = st.Close() })
	return st
}

// newTestService builds an auth service over a throwaway store, seeded and
// ready for handler-level tests that bypass the HTTP server. The store
// answers too, so the caller can wire it behind the fleet manager.
func newTestService(t *testing.T, opts ...auth.Option) (*auth.Service, *store.Store) {
	t.Helper()
	st := newTestStore(t)

	svc, err := auth.NewService(st,
		append([]auth.Option{auth.WithBcryptCost(bcrypt.MinCost)}, opts...)...)
	require.NoError(t, err)
	require.NoError(t, svc.EnsureUser(t.Context(), "jent"))
	return svc, st
}

// newTestAPI builds the full handler over a throwaway store behind
// httptest, with a cookie-jarred client for authenticated flows.
func newTestAPI(t *testing.T) (*httptest.Server, *http.Client) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), store.FileName))
	require.NoError(t, err)
	t.Cleanup(func() { _ = st.Close() })

	svc, err := auth.NewService(st, auth.WithBcryptCost(bcrypt.MinCost))
	require.NoError(t, err)
	require.NoError(t, svc.EnsureUser(t.Context(), "jent"))
	server := httptest.NewServer(Handler(Config{Auth: svc, Fleet: newTestFleet(t), Log: testLogger()}))
	t.Cleanup(server.Close)

	jar, err := cookiejar.New(nil)
	require.NoError(t, err)
	return server, &http.Client{Jar: jar}
}

// call issues one request against the test server and returns the response.
func call(t *testing.T, client *http.Client, baseURL, method, path string, body io.Reader) *http.Response {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), method, baseURL+path, body)
	require.NoError(t, err)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := client.Do(req)
	require.NoError(t, err)
	t.Cleanup(func() { _ = resp.Body.Close() })
	return resp
}

// callJSON issues a JSON request and decodes the response body into T.
func callJSON[T any](t *testing.T, client *http.Client, baseURL, method, path string, body any) (int, T) {
	t.Helper()
	raw, err := json.Marshal(body)
	require.NoError(t, err)

	resp := call(t, client, baseURL, method, path, strings.NewReader(string(raw)))
	var out T
	readErr := json.NewDecoder(resp.Body).Decode(&out)
	if readErr != nil && readErr != io.EOF { // 204s decode to the zero value
		require.NoError(t, readErr)
	}
	return resp.StatusCode, out
}

// apiStore adapts the SQLite store to fleet's Store interface, mirroring
// pkg/app's production adapter.
type apiStore struct{ st *store.Store }

var _ fleet.Store = apiStore{}

func (a apiStore) CreateChild(ctx context.Context, rec fleet.ChildRecord) (int64, error) {
	return a.st.CreateChild(ctx, childRow(rec))
}

func (a apiStore) CreateChildIfAbsent(ctx context.Context, rec fleet.ChildRecord) (int64, bool, error) {
	return a.st.CreateChildIfAbsent(ctx, childRow(rec))
}

func (a apiStore) UpdateChild(ctx context.Context, rec fleet.ChildRecord) error {
	return a.st.UpdateChild(ctx, childRow(rec))
}

func (a apiStore) DeleteChild(ctx context.Context, id int64) error {
	return a.st.DeleteChild(ctx, id)
}

func (a apiStore) Children(ctx context.Context) ([]fleet.ChildRecord, error) {
	rows, err := a.st.Children(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]fleet.ChildRecord, 0, len(rows))
	for _, ch := range rows {
		out = append(out, fleet.ChildRecord{
			ID: ch.ID, PID: ch.PID, SessionID: ch.SessionID, SessionName: ch.SessionName,
			Workspace: ch.Workspace, Argv: ch.Argv, LogPath: ch.LogPath, StartedAt: ch.StartedAt,
			ExitedAt: ch.ExitedAt, ExitCode: ch.ExitCode, ExitNote: ch.ExitNote, LogTail: ch.LogTail,
			Origin: ch.Origin, Oneshot: ch.Oneshot, LaunchMode: ch.LaunchMode,
			LaunchTarget: ch.LaunchTarget, Model: ch.Model, CommandPrefix: ch.CommandPrefix,
		})
	}
	return out, nil
}

// childRow maps fleet's record onto the store row: identity, origin and
// spawn facts ride the insert, exit facts the update.
func childRow(rec fleet.ChildRecord) store.Child {
	return store.Child{
		ID: rec.ID, PID: rec.PID, SessionID: rec.SessionID, SessionName: rec.SessionName,
		Workspace: rec.Workspace, Argv: rec.Argv, LogPath: rec.LogPath, StartedAt: rec.StartedAt,
		ExitedAt: rec.ExitedAt, ExitCode: rec.ExitCode, ExitNote: rec.ExitNote, LogTail: rec.LogTail,
		Origin: rec.Origin, Oneshot: rec.Oneshot, LaunchMode: rec.LaunchMode,
		LaunchTarget: rec.LaunchTarget, Model: rec.Model, CommandPrefix: rec.CommandPrefix,
	}
}

func (a apiStore) SetSessionTitle(ctx context.Context, sessionID, title string) error {
	return a.st.SetSessionTitle(ctx, sessionID, title)
}

func (a apiStore) SessionTitles(ctx context.Context) (map[string]string, error) {
	return a.st.SessionTitles(ctx)
}

func (a apiStore) SessionTitle(ctx context.Context, sessionID string) (string, bool, error) {
	return a.st.SessionTitle(ctx, sessionID)
}

func (a apiStore) Setting(ctx context.Context, key string) (string, error) {
	return a.st.Setting(ctx, key)
}

func (a apiStore) SetSetting(ctx context.Context, key, value string) error {
	return a.st.SetSetting(ctx, key, value)
}

func (a apiStore) RecordRecallLine(ctx context.Context,
	workspace, text string, at time.Time,
) (int64, error) {
	return a.st.RecordRecallLine(ctx, workspace, text, at)
}

func (a apiStore) ScrubRecallLine(ctx context.Context, id int64) error {
	err := a.st.ScrubRecallLine(ctx, id)
	if errors.Is(err, store.ErrNotFound) {
		return nil // the cap already pruned the row, nothing to withhold
	}
	return err
}

func (a apiStore) RecallLines(ctx context.Context,
	workspace, query string, limit int,
) ([]fleet.RecallLine, error) {
	rows, err := a.st.RecallLines(ctx, workspace, query, limit)
	if err != nil {
		return nil, err
	}
	out := make([]fleet.RecallLine, len(rows))
	for i, r := range rows {
		out[i] = fleet.RecallLine{ID: r.ID, Text: r.Text, CreatedAt: r.CreatedAt}
	}
	return out, nil
}

func (a apiStore) AckDialog(ctx context.Context,
	sessionID string, pid int, dialogID uint64, at time.Time,
) error {
	return a.st.AckDialog(ctx, sessionID, pid, dialogID, at)
}

func (a apiStore) AckTurn(ctx context.Context,
	sessionID string, turnEnd int64, at time.Time,
) error {
	return a.st.AckTurn(ctx, sessionID, turnEnd, at)
}

func (a apiStore) DialogAcks(ctx context.Context) ([]fleet.DialogAck, error) {
	rows, err := a.st.DialogAcks(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]fleet.DialogAck, len(rows))
	for i, r := range rows {
		out[i] = fleet.DialogAck{
			SessionID: r.SessionID, PID: r.PID,
			DialogID: r.DialogID, AckedAt: r.AckedAt,
		}
	}
	return out, nil
}

func (a apiStore) TurnAcks(ctx context.Context) (map[string]int64, error) {
	return a.st.TurnAcks(ctx)
}

func (a apiStore) SaveChain(ctx context.Context, ch fleet.Chain) error {
	return a.st.SaveChain(ctx, chainRow(ch))
}

func (a apiStore) DeleteChain(ctx context.Context, id string) error {
	return a.st.DeleteChain(ctx, id)
}

func (a apiStore) LoadChains(ctx context.Context) ([]fleet.Chain, error) {
	rows, err := a.st.LoadChains(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]fleet.Chain, len(rows))
	for i, ch := range rows {
		out[i] = fleet.Chain{
			ID: ch.ID, ParentID: ch.ParentID, ChildID: ch.ChildID,
			FinalPrompt: ch.FinalPrompt, ChildPrompt: ch.ChildPrompt, Command: ch.Command,
			StopParent: ch.StopParent, PendingID: ch.PendingID, FinalAt: ch.FinalAt,
			State: ch.State, Reason: ch.Reason, Mark: ch.Mark,
			Composed: ch.Composed, FinalAttempt: ch.FinalAttempt,
			CreatedAt: ch.CreatedAt, UpdatedAt: ch.UpdatedAt,
		}
	}
	return out, nil
}

// chainRow maps fleet's record onto the store row verbatim.
func chainRow(ch fleet.Chain) store.Chain {
	return store.Chain{
		ID: ch.ID, ParentID: ch.ParentID, ChildID: ch.ChildID,
		FinalPrompt: ch.FinalPrompt, ChildPrompt: ch.ChildPrompt, Command: ch.Command,
		StopParent: ch.StopParent, PendingID: ch.PendingID, FinalAt: ch.FinalAt,
		State: ch.State, Reason: ch.Reason, Mark: ch.Mark,
		Composed: ch.Composed, FinalAttempt: ch.FinalAttempt,
		CreatedAt: ch.CreatedAt, UpdatedAt: ch.UpdatedAt,
	}
}

func (a apiStore) SavePark(ctx context.Context, p fleet.ParkedPrompt) (int64, error) {
	return a.st.SavePark(ctx, store.Park{
		SessionID: p.SessionID, Line: p.Line, PendingID: p.PendingID,
		QueuedAt: p.QueuedAt.UnixMilli(),
	})
}

func (a apiStore) DeletePark(ctx context.Context, id int64) error {
	return a.st.DeletePark(ctx, id)
}

func (a apiStore) ClearParks(ctx context.Context, sessionID string) error {
	return a.st.ClearParks(ctx, sessionID)
}

func (a apiStore) LoadParks(ctx context.Context) ([]fleet.ParkedPrompt, error) {
	rows, err := a.st.LoadParks(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]fleet.ParkedPrompt, len(rows))
	for i, p := range rows {
		var queuedAt time.Time
		if p.QueuedAt != 0 {
			queuedAt = time.UnixMilli(p.QueuedAt)
		}
		out[i] = fleet.ParkedPrompt{
			ID: p.ID, SessionID: p.SessionID, Line: p.Line,
			PendingID: p.PendingID, QueuedAt: queuedAt,
		}
	}
	return out, nil
}

func (a apiStore) SaveGroup(ctx context.Context, g fleet.Group) error {
	return a.st.SaveGroup(ctx, store.Group{
		ID: g.ID, Name: g.Name, Color: g.Color,
		CreatedAt: g.CreatedAt, UpdatedAt: g.UpdatedAt,
	})
}

func (a apiStore) AssignSessions(ctx context.Context, groupID string, sessionIDs []string) error {
	return a.st.AssignSessions(ctx, groupID, sessionIDs)
}

func (a apiStore) DeleteGroup(ctx context.Context, id string) error {
	return a.st.DeleteGroup(ctx, id)
}

func (a apiStore) LoadGroups(ctx context.Context) ([]fleet.Group, error) {
	rows, err := a.st.LoadGroups(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]fleet.Group, len(rows))
	for i, g := range rows {
		out[i] = fleet.Group{
			ID: g.ID, Name: g.Name, Color: g.Color, Members: g.Members,
			CreatedAt: g.CreatedAt, UpdatedAt: g.UpdatedAt,
		}
	}
	return out, nil
}

func (a apiStore) LoadRecovery(ctx context.Context) (fleet.RecoveryRecord, bool, error) {
	rec, ok, err := a.st.LoadRecovery(ctx)
	return fleet.RecoveryRecord{
		State: rec.State, CreatedAt: rec.CreatedAt, UpdatedAt: rec.UpdatedAt,
		ResolvedAt: rec.ResolvedAt, Payload: rec.Payload,
	}, ok, err
}

func (a apiStore) SaveRecovery(ctx context.Context, rec fleet.RecoveryRecord) error {
	return a.st.SaveRecovery(ctx, store.Recovery{
		State: rec.State, CreatedAt: rec.CreatedAt, UpdatedAt: rec.UpdatedAt,
		ResolvedAt: rec.ResolvedAt, Payload: rec.Payload,
	})
}

func (a apiStore) RebindSession(ctx context.Context, oldID, newID string) error {
	return a.st.RebindSession(ctx, oldID, newID)
}

// bootstrapAndLogin brings a fresh service past bootstrap and signs in.
func bootstrapAndLogin(t *testing.T, client *http.Client, baseURL string) {
	t.Helper()
	code, _ := callJSON[struct{}](t, client, baseURL, http.MethodPost, "/api/auth/bootstrap", map[string]string{"password": "hunter2"})
	require.Equal(t, http.StatusNoContent, code)

	code, _ = callJSON[struct{}](t, client, baseURL, http.MethodPost, "/api/auth/login", map[string]any{"username": "jent", "password": "hunter2"})
	require.Equal(t, http.StatusNoContent, code)
}

// newFleetAPI builds the full handler over a live fleet manager pointed at a
// temp AJENT_HOME, behind httptest with a cookie-jarred client. The credential
// recheck runs shortened so revocation and expiry surface in test time.
func newFleetAPI(t *testing.T, opts ...auth.Option) (*httptest.Server, *http.Client, string) {
	t.Helper()
	home := testutil.IsolateHome(t)

	svc, st := newTestService(t, opts...)
	fleetMgr := fleet.New(fleet.Options{
		Log:          testLogger(),
		PollInterval: 10 * time.Millisecond,
		BackoffBase:  5 * time.Millisecond,
		BackoffMax:   50 * time.Millisecond,
		Store:        apiStore{st: st},
	})
	fleetMgr.Start(t.Context())
	t.Cleanup(fleetMgr.Stop)

	server := httptest.NewServer(Handler(Config{
		Auth: svc, Fleet: fleetMgr, Log: testLogger(),
		StreamRecheckEvery: 20 * time.Millisecond,
	}))
	t.Cleanup(server.Close)

	jar, err := cookiejar.New(nil)
	require.NoError(t, err)
	client := &http.Client{Jar: jar}
	bootstrapAndLogin(t, client, server.URL)
	return server, client, home
}

// waitOnline blocks until the fleet listing reports the session live.
func waitOnline(t *testing.T, client *http.Client, base, sessionID string) {
	t.Helper()
	require.Eventually(t, func() bool {
		code, body := callJSON[[]map[string]any](t, client, base, http.MethodGet, "/api/sessions", nil)
		if code != http.StatusOK || len(body) != 1 {
			return false
		}
		return body[0]["sessionId"] == sessionID && body[0]["state"] == "online"
	}, 3*time.Second, 20*time.Millisecond)
}

// entryOf builds one committed message transcript entry.
func entryOf(id, parent string) session.Entry {
	data, err := json.Marshal(session.MessageData{Message: llm.Text(llm.RoleUser, "hello")})
	if err != nil { // unreachable for plain message payloads
		panic(err)
	}
	return session.Entry{ID: id, ParentID: parent, Type: session.TypeMessage, Data: data}
}

// sessionHarness serves the session endpoints over a temp ajent home whose
// fleet discovers real stub sessions and persists titles to its own store.
type sessionHarness struct {
	t      *testing.T
	server *httptest.Server
	client *http.Client
	mgr    *fleet.Manager
	st     *store.Store
}

// newSessionAPI builds the harness with an authenticated client. The ajent
// home stays short, since unix socket paths cap at ~108 bytes.
func newSessionAPI(t *testing.T) *sessionHarness {
	t.Helper()
	testutil.IsolateHome(t)

	st, err := store.Open(filepath.Join(t.TempDir(), store.FileName))
	require.NoError(t, err)
	t.Cleanup(func() { _ = st.Close() })

	svc, err := auth.NewService(st, auth.WithBcryptCost(bcrypt.MinCost))
	require.NoError(t, err)
	require.NoError(t, svc.EnsureUser(t.Context(), "jent"))

	mgr := fleet.New(fleet.Options{
		Log:          testLogger(),
		PollInterval: 10 * time.Millisecond,
		BackoffBase:  5 * time.Millisecond,
		BackoffMax:   50 * time.Millisecond,
		Store:        apiStore{st: st},
	})
	mgr.Start(t.Context())
	t.Cleanup(mgr.Stop)

	server := httptest.NewServer(Handler(Config{Auth: svc, Fleet: mgr, Log: testLogger()}))
	t.Cleanup(server.Close)

	jar, err := cookiejar.New(nil)
	require.NoError(t, err)
	client := &http.Client{Jar: jar}
	bootstrapAndLogin(t, client, server.URL)
	return &sessionHarness{t: t, server: server, client: client, mgr: mgr, st: st}
}

// newStub binds one stub session without the fleet watching it yet, so tests
// can script snapshots and transcripts before attach.
func (h *sessionHarness) newStub(id string, opts fleettest.Options) *fleettest.Stub {
	h.t.Helper()
	opts.SessionID = id
	return fleettest.New(h.t, os.Getenv(paths.EnvHome), opts)
}

// serve publishes a stub's registry record and waits for the fleet to attach.
// The record names no workspace, so a first sighting's own workspace grouping
// stays silent: these tests drive the group endpoints by hand.
func (h *sessionHarness) serve(f *fleettest.Stub) {
	h.t.Helper()
	f.WriteRegistryWithoutWorkspace(h.t, os.Getpid(), time.Now())
	h.awaitOnline(f)
}

func (h *sessionHarness) awaitOnline(f *fleettest.Stub) {
	h.t.Helper()
	require.Eventually(h.t, func() bool {
		for _, st := range h.mgr.Sessions() {
			if st.SessionID == f.SessionID() && st.State == fleet.ChildOnline {
				return true
			}
		}
		return false
	}, 2*time.Second, 5*time.Millisecond)
}

// awaitSessionState blocks until one listed session reads the wanted state.
func awaitSessionState(h *sessionHarness, id, state string) {
	h.t.Helper()
	require.Eventually(h.t, func() bool {
		for _, st := range h.mgr.Sessions() {
			if st.SessionID == id && st.State == state {
				return true
			}
		}
		return false
	}, 2*time.Second, 5*time.Millisecond)
}

// addSession registers one stub session and waits for the fleet to attach.
func (h *sessionHarness) addSession(id string, opts fleettest.Options) *fleettest.Stub {
	h.t.Helper()
	f := h.newStub(id, opts)
	h.serve(f)
	return f
}

// get issues one authenticated GET and decodes the body into T.
func get[T any](h *sessionHarness, path string) (int, T) {
	h.t.Helper()
	return callJSON[T](h.t, h.client, h.server.URL, http.MethodGet, path, nil)
}

// post issues one authenticated POST with a JSON body and decodes into T.
func post[T any](h *sessionHarness, path string, body any) (int, T) {
	h.t.Helper()
	return callJSON[T](h.t, h.client, h.server.URL, http.MethodPost, path, body)
}

// put issues one authenticated PUT with a JSON body and decodes into T.
func put[T any](h *sessionHarness, path string, body any) (int, T) {
	h.t.Helper()
	return callJSON[T](h.t, h.client, h.server.URL, http.MethodPut, path, body)
}

// patch issues one authenticated PATCH with a JSON body and decodes into T.
func patch[T any](h *sessionHarness, path string, body any) (int, T) {
	h.t.Helper()
	return callJSON[T](h.t, h.client, h.server.URL, http.MethodPatch, path, body)
}

// drop issues one authenticated DELETE and decodes the response into T.
func drop[T any](h *sessionHarness, path string) (int, T) {
	h.t.Helper()
	return callJSON[T](h.t, h.client, h.server.URL, http.MethodDelete, path, nil)
}

// requireCoded asserts one refusal reached the browser with its code intact.
func requireCoded(h *sessionHarness, status int, wantCode string, got int, body errorBody) {
	h.t.Helper()
	require.Equal(h.t, status, got)
	assert.Equal(h.t, wantCode, body.Error)
}

// mustJSON re-encodes one decoded params map for whole-body comparison.
func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	raw, err := json.Marshal(v)
	require.NoError(t, err)
	return raw
}

// receivedParams collects every recorded request of one method, decoded.
func receivedParams[T any](h *sessionHarness, f *fleettest.Stub, method string) []T {
	h.t.Helper()
	var out []T
	for _, req := range f.Received() {
		if req.Method != method {
			continue
		}
		var p T
		require.NoError(h.t, json.Unmarshal(req.Params, &p))
		out = append(out, p)
	}
	return out
}

func ptr[T any](v T) *T { return &v }

// transcriptEntry marshals one payload into a stub transcript entry.
func transcriptEntry(t *testing.T, id, parent string, typ session.Type, data any) fleettest.Entry {
	t.Helper()
	raw, err := json.Marshal(data)
	require.NoError(t, err)
	return fleettest.Entry{ID: id, ParentID: parent, Type: typ, TS: 100, Data: raw}
}

// promptEntry builds one user-prompt transcript entry.
func promptEntry(t *testing.T, id, parent, text string) fleettest.Entry {
	t.Helper()
	return transcriptEntry(t, id, parent, session.TypeMessage,
		session.MessageData{Message: llm.Text(llm.RoleUser, text)})
}
