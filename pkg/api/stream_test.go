package api

import (
	"encoding/json"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/jentfoo/ajent-swarm/pkg/auth"
	"github.com/jentfoo/ajent-swarm/pkg/fleet"
	fleettest "github.com/jentfoo/ajent-swarm/pkg/fleet/fleettest"
	"github.com/jentfoo/ajent/pkg/ctl"
)

// authCookie returns the raw session cookie header value after login.
func authCookie(t *testing.T, client *http.Client, base string) string {
	t.Helper()
	u, err := url.Parse(base)
	require.NoError(t, err)
	for _, c := range client.Jar.Cookies(u) {
		if c.Name == auth.SessionCookieName {
			return c.Name + "=" + c.Value
		}
	}
	t.Fatal("no session cookie in the jar")
	return ""
}

// dialStream opens an authenticated WebSocket to /api/stream.
func dialStream(t *testing.T, base string, header http.Header) (*websocket.Conn, *http.Response, error) {
	t.Helper()
	u := "ws" + base[4:] + "/api/stream"
	return websocket.DefaultDialer.Dial(u, header)
}

// readWSRaw pulls one raw stream frame, frames arrive once the handler runs.
func readWSRaw(t *testing.T, ws *websocket.Conn) []byte {
	t.Helper()
	var raw json.RawMessage
	if err := ws.ReadJSON(&raw); err != nil {
		t.Fatalf("read stream frame: %v", err)
	}
	return raw
}

// fleetWire decodes the envelope of any stream frame.
type fleetWire struct {
	Type  string    `json:"type"`
	Code  string    `json:"code,omitempty"`
	Event ctl.Event `json:"event,omitempty"`
}

func readWSFrame(t *testing.T, ws *websocket.Conn) fleetWire {
	t.Helper()
	raw := readWSRaw(t, ws)
	var f fleetWire
	require.NoError(t, json.Unmarshal(raw, &f))
	return f
}

// expectWSFrame drains frames until one of the wanted type arrives.
func expectWSFrame(t *testing.T, ws *websocket.Conn, want string) fleetWire {
	t.Helper()
	for range 50 {
		f := readWSFrame(t, ws)
		if f.Type == want {
			return f
		}
	}
	t.Fatalf("no %s frame arrived", want)
	return fleetWire{}
}

// sendFrame writes one client frame to the socket.
func sendFrame(t *testing.T, ws *websocket.Conn, f fleet.ClientFrame) {
	t.Helper()
	require.NoError(t, ws.WriteJSON(f))
}

// awaitClose waits for the server to end the socket, an open stream fails the
// test instead of hanging it.
func awaitClose(t *testing.T, ws *websocket.Conn) {
	t.Helper()
	closed := make(chan struct{})
	go func() {
		defer close(closed)
		for {
			if _, _, err := ws.ReadMessage(); err != nil {
				return
			}
		}
	}()
	select {
	case <-closed:
	case <-time.After(3 * time.Second):
		t.Fatal("the stream stayed open")
	}
}

func TestStreamSink(t *testing.T) {
	t.Parallel()

	t.Run("live_until_retired", func(t *testing.T) {
		s := newStreamSink()
		assert.True(t, s.live())
		s.retire()
		assert.False(t, s.live())
		s.retire() // a second unsubscribe or teardown path stays quiet
		assert.False(t, s.live())
	})
}

func TestStreamConnDeliverFrame(t *testing.T) {
	t.Parallel()

	t.Run("retired_sink_never_queues", func(t *testing.T) {
		sc := &streamConn{send: make(chan streamFrame, 1), done: make(chan struct{})}
		sink := newStreamSink()
		sink.retire()
		sc.deliverFrame(sink, []byte("stale"))
		assert.Empty(t, sc.send)
	})

	t.Run("retire_releases_a_parked_forwarder", func(t *testing.T) {
		sc := &streamConn{send: make(chan streamFrame, 1), done: make(chan struct{})}
		sink := newStreamSink()
		sc.deliverFrame(sink, []byte("first")) // the queue is full behind it
		released := make(chan struct{})
		go func() {
			sc.deliverFrame(sink, []byte("second"))
			close(released)
		}()
		sink.retire()
		select {
		case <-released:
		case <-time.After(2 * time.Second):
			t.Fatal("retire left the forwarder parked on the full queue")
		}
		require.Len(t, sc.send, 1)
		assert.Equal(t, []byte("first"), (<-sc.send).data)
	})
}

// TestStreamCredentialEnd pins the stream side of session revocation: the
// upgrade authenticates once, so an ended credential must end its sockets.
func TestStreamCredentialEnd(t *testing.T) {
	t.Run("logout_ends_the_stream", func(t *testing.T) {
		server, client, home := newFleetAPI(t)

		f := fleettest.New(t, home, fleettest.Options{SessionID: "01LOGOUTSTRM0000", Name: "logout"})
		f.WriteRegistry(t, os.Getpid(), time.Now())
		waitOnline(t, client, server.URL, f.SessionID())

		cookie := authCookie(t, client, server.URL)
		ws, _, err := dialStream(t, server.URL, http.Header{"Cookie": []string{cookie}})
		require.NoError(t, err)
		t.Cleanup(func() { _ = ws.Close() })
		sendFrame(t, ws, fleet.ClientFrame{Type: "subscribe", SessionID: f.SessionID()})
		expectWSFrame(t, ws, "init")

		// the revoked session ends its live stream, subscriptions included
		code, _ := callJSON[struct{}](t, client, server.URL, http.MethodPost, "/api/auth/logout", nil)
		require.Equal(t, http.StatusNoContent, code)
		awaitClose(t, ws)

		// the dead cookie cannot reopen one
		_, resp, err := dialStream(t, server.URL, http.Header{"Cookie": []string{cookie}})
		require.Error(t, err)
		if resp != nil {
			t.Cleanup(func() { _ = resp.Body.Close() })
			assert.Equal(t, http.StatusUnauthorized, resp.StatusCode)
		}
	})

	t.Run("logout_keeps_other_sessions_streams", func(t *testing.T) {
		hbPingEvery = 30 * time.Millisecond
		t.Cleanup(func() { hbPingEvery = defaultPingEvery })

		server, client, _ := newFleetAPI(t)

		// a second browser signs in under its own session
		jar, err := cookiejar.New(nil)
		require.NoError(t, err)
		other := &http.Client{Jar: jar}
		code, _ := callJSON[struct{}](t, other, server.URL, http.MethodPost, "/api/auth/login",
			map[string]any{"username": "jent", "password": "hunter2"})
		require.Equal(t, http.StatusNoContent, code)

		otherCookie := authCookie(t, other, server.URL)
		ws, _, err := dialStream(t, server.URL, http.Header{"Cookie": []string{otherCookie}})
		require.NoError(t, err)
		t.Cleanup(func() { _ = ws.Close() })

		// one session's sign-out ends only its own stream, the other one keeps
		// heartbeating
		code, _ = callJSON[struct{}](t, client, server.URL, http.MethodPost, "/api/auth/logout", nil)
		require.Equal(t, http.StatusNoContent, code)
		expectWSFrame(t, ws, "heartbeat")
	})

	t.Run("token_revocation_ends_the_stream", func(t *testing.T) {
		server, client, _ := newFleetAPI(t)

		code, body := callJSON[map[string]string](t, client, server.URL, http.MethodPost,
			"/api/tokens", map[string]string{"name": "stream"})
		require.Equal(t, http.StatusCreated, code)
		secret := body["token"]
		require.NotEmpty(t, secret)

		ws, _, err := dialStream(t, server.URL,
			http.Header{"Authorization": []string{"Bearer " + secret}})
		require.NoError(t, err)
		t.Cleanup(func() { _ = ws.Close() })

		// revoking the token ends the streams it authenticated
		code, _ = callJSON[struct{}](t, client, server.URL, http.MethodDelete, "/api/tokens/stream", nil)
		require.Equal(t, http.StatusNoContent, code)
		awaitClose(t, ws)
	})

	t.Run("expired_session_ends_the_stream", func(t *testing.T) {
		var now atomic.Int64
		now.Store(time.Now().Unix())
		server, client, _ := newFleetAPI(t,
			auth.WithClock(func() time.Time { return time.Unix(now.Load(), 0) }))

		cookie := authCookie(t, client, server.URL)
		ws, _, err := dialStream(t, server.URL, http.Header{"Cookie": []string{cookie}})
		require.NoError(t, err)
		t.Cleanup(func() { _ = ws.Close() })

		// past the session's expiry the next recheck ends the socket
		now.Store(time.Now().Add(8 * 24 * time.Hour).Unix())
		awaitClose(t, ws)
	})
}

func TestStream(t *testing.T) {
	t.Run("requires_auth", func(t *testing.T) {
		server, _, _ := newFleetAPI(t)
		// a jarless client: no cookie and no bearer token
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, server.URL+"/api/stream", nil)
		require.NoError(t, err)
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		t.Cleanup(func() { _ = resp.Body.Close() })
		assert.Equal(t, http.StatusUnauthorized, resp.StatusCode)
	})

	t.Run("checks_origin", func(t *testing.T) {
		server, client, _ := newFleetAPI(t)
		cookie := authCookie(t, client, server.URL)
		ws, resp, err := dialStream(t, server.URL, http.Header{
			"Cookie": []string{cookie},
			"Origin": []string{"http://evil.example"},
		})
		require.Error(t, err) // the handshake itself refuses
		assert.Nil(t, ws)
		if resp != nil {
			t.Cleanup(func() { _ = resp.Body.Close() })
			assert.Equal(t, http.StatusForbidden, resp.StatusCode)
		}
	})

	t.Run("subscribe_init_and_events", func(t *testing.T) {
		server, client, home := newFleetAPI(t)

		f := fleettest.New(t, home, fleettest.Options{SessionID: "01STREAMTEST00000", Name: "stream"})
		first := entryOf("01STRENTRYA0000000", "")
		second := entryOf("01STRENTRYB0000000", first.ID)
		f.SetSnapshot(ctl.State{
			Session: ctl.Session{ID: f.SessionID()},
			Model:   ctl.ModelState{Key: "p/m"},
		})
		f.WriteTranscript(t, first, second) // the head moves to the newest entry
		f.WriteRegistry(t, os.Getpid(), time.Now())

		// wait for the actor to attach so the subscribe cannot race discovery
		waitOnline(t, client, server.URL, f.SessionID())

		cookie := authCookie(t, client, server.URL)
		ws, _, err := dialStream(t, server.URL, http.Header{"Cookie": []string{cookie}})
		require.NoError(t, err)
		t.Cleanup(func() { _ = ws.Close() })

		sendFrame(t, ws, fleet.ClientFrame{Type: "subscribe", SessionID: f.SessionID()})
		var msg fleet.InitFrame
		require.NoError(t, json.Unmarshal(readWSRaw(t, ws), &msg))
		assert.Equal(t, fleet.FrameInit, msg.Type)
		assert.Equal(t, f.SessionID(), msg.SessionID)
		assert.Equal(t, os.Getpid(), msg.PID) // the serving instance, twin acks key on it
		assert.Equal(t, "p/m", msg.State.Model.Key)
		require.Len(t, msg.Entries, 2) // committed history backfills the init

		// a live event reaches the subscriber verbatim
		f.Broadcast(ctl.EventIdle, ctl.IdleData{Idle: true})
		ev := expectWSFrame(t, ws, "event")
		assert.Equal(t, ctl.EventIdle, ev.Event.Name)

		// sync re-pushes the reconciled state in place
		sendFrame(t, ws, fleet.ClientFrame{Type: "sync", SessionID: f.SessionID()})
		expectWSFrame(t, ws, "init")

		// unknown sessions answer with an error frame, the connection stays open
		sendFrame(t, ws, fleet.ClientFrame{Type: "subscribe", SessionID: "01NOBODY00000000"})
		errFrame := expectWSFrame(t, ws, "error")
		assert.Equal(t, "unknown_session", errFrame.Code)

		// unsubscribe stops delivery for that session only. Resubscribing doubles
		// as the barrier proving the actor served the detach: both ride its mailbox
		// in order, and events applied in between reach no subscriber.
		sendFrame(t, ws, fleet.ClientFrame{Type: "unsubscribe", SessionID: f.SessionID()})
		f.Broadcast(ctl.EventIdle, ctl.IdleData{Idle: false}) // races the detach at worst
		sendFrame(t, ws, fleet.ClientFrame{Type: "subscribe", SessionID: f.SessionID()})
		expectWSFrame(t, ws, "init")

		// live events resume on the fresh subscription
		f.Broadcast(ctl.EventIdle, ctl.IdleData{Idle: true})
		ev = expectWSFrame(t, ws, "event")
		assert.Equal(t, ctl.EventIdle, ev.Event.Name)
	})

	t.Run("heartbeat_flows", func(t *testing.T) {
		server, client, _ := newFleetAPI(t)

		hbPingEvery = 30 * time.Millisecond
		t.Cleanup(func() { hbPingEvery = defaultPingEvery })

		cookie := authCookie(t, client, server.URL)
		ws, _, err := dialStream(t, server.URL, http.Header{"Cookie": []string{cookie}})
		require.NoError(t, err)
		t.Cleanup(func() { _ = ws.Close() })

		// no subscription needed: the heartbeat is per connection
		raw := readWSRaw(t, ws)
		var f fleetWire
		require.NoError(t, json.Unmarshal(raw, &f))
		assert.Equal(t, "heartbeat", f.Type)
	})

	t.Run("multi_viewer_isolation", func(t *testing.T) {
		server, client, home := newFleetAPI(t)

		f := fleettest.New(t, home, fleettest.Options{SessionID: "01MULTIVIEW000000"})
		first := entryOf("01MVENTRYA0000000", "")
		f.SetSnapshot(ctl.State{
			Session: ctl.Session{ID: f.SessionID()},
			Model:   ctl.ModelState{Key: "p/m"},
		})
		f.WriteTranscript(t, first)
		f.WriteRegistry(t, os.Getpid(), time.Now())
		waitOnline(t, client, server.URL, f.SessionID())

		cookie := authCookie(t, client, server.URL)
		header := http.Header{"Cookie": []string{cookie}}
		ws1, _, err := dialStream(t, server.URL, header)
		require.NoError(t, err)
		t.Cleanup(func() { _ = ws1.Close() })
		ws2, _, err := dialStream(t, server.URL, header)
		require.NoError(t, err)
		t.Cleanup(func() { _ = ws2.Close() })

		sendFrame(t, ws1, fleet.ClientFrame{Type: "subscribe", SessionID: f.SessionID()})
		sendFrame(t, ws2, fleet.ClientFrame{Type: "subscribe", SessionID: f.SessionID()})
		for _, ws := range []*websocket.Conn{ws1, ws2} {
			var init fleet.InitFrame
			require.NoError(t, json.Unmarshal(readWSRaw(t, ws), &init))
			assert.Equal(t, f.SessionID(), init.SessionID)
		}

		// one viewer leaves, the other keeps streaming
		sendFrame(t, ws1, fleet.ClientFrame{Type: "unsubscribe", SessionID: f.SessionID()})
		f.Broadcast(ctl.EventIdle, ctl.IdleData{Idle: true})
		ev := expectWSFrame(t, ws2, "event")
		assert.Equal(t, ctl.EventIdle, ev.Event.Name)

		// Refused subscribes name their session, so per-session viewers can route
		// the failure instead of guessing. A racing event may still be queued in
		// front, so drain until the error frame arrives.
		sendFrame(t, ws1, fleet.ClientFrame{Type: "subscribe", SessionID: "01NOBODY00000000"})
		var refused fleet.ErrorFrame
		for range 50 {
			var env struct {
				Type string `json:"type"`
				fleet.ErrorFrame
			}
			require.NoError(t, json.Unmarshal(readWSRaw(t, ws1), &env))
			if env.Type == "error" {
				refused = env.ErrorFrame
				break
			}
		}
		assert.Equal(t, "unknown_session", refused.Code)
		assert.Equal(t, "01NOBODY00000000", refused.SessionID)
	})
}
