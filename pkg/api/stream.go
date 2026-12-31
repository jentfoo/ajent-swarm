package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"sync"
	"time"

	"github.com/go-analyze/bulk"
	"github.com/gorilla/websocket"

	"github.com/jentfoo/ajent-swarm/pkg/fleet"
)

// Stream timings. Pings keep half-open sockets surfacing quickly: browsers
// pong automatically, and any inbound frame refreshes the read deadline.
const (
	wsWriteWait      = 10 * time.Second
	hbPongWait       = 60 * time.Second
	defaultPingEvery = 20 * time.Second
	wsReadLimit      = 16 << 10 // client frames carry ids, never content
	sendQueueSize    = 256
)

// hbPingEvery is a var so tests can shorten the liveness cadence.
var hbPingEvery = defaultPingEvery

// noticeQueue buffers broadcast notices behind one browser. Overflow drops
// the toast, never the session: fail-open like every other stream queue.
const noticeQueue = 16

// upgrader admits same-origin handshakes only. Auth ran in the middleware,
// and session cookies are SameSite=Lax, so a cross-origin browser page can
// neither read nor attach.
var upgrader = websocket.Upgrader{CheckOrigin: sameOrigin}

func sameOrigin(r *http.Request) bool {
	raw := r.Header.Get("Origin")
	if raw == "" { // non-browser clients authenticate with bearer tokens
		return true
	}
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	return u.Host == r.Host
}

// streamSink cancels one subscription's frames on the shared socket queue:
// retired before the fleet unsubscribe, so a frame already queued behind
// others never reaches a client that dropped or replaced its subscription.
type streamSink struct {
	done chan struct{}
	once sync.Once
}

func newStreamSink() *streamSink { return &streamSink{done: make(chan struct{})} }

// retire marks the sink dead and never blocks, the read loop and teardown
// both run it.
func (s *streamSink) retire() { s.once.Do(func() { close(s.done) }) }

func (s *streamSink) live() bool {
	select {
	case <-s.done:
		return false
	default:
		return true
	}
}

// streamFrame is one queued socket write, tagged with its subscription's
// sink so a retired subscription's leftovers drop before the socket sees
// them. Connection-level frames carry none.
type streamFrame struct {
	data []byte
	sink *streamSink
}

// streamSubscription pairs a fleet subscription with the sink its frames
// retire with.
type streamSubscription struct {
	sub  *fleet.Subscription
	sink *streamSink
}

// streamConn is one browser's multiplexed connection: a single send queue all
// of its subscriptions feed, one write pump, one read loop.
type streamConn struct {
	srv  *apiServer
	ws   *websocket.Conn
	send chan streamFrame
	done chan struct{}
	once sync.Once

	mu           sync.Mutex
	subs         map[string]*streamSubscription
	noticeCancel func() // unregisters the broadcast sink, nil before registration
}

// handleStream upgrades and serves /api/stream until either side drops.
func (s *apiServer) handleStream(w http.ResponseWriter, r *http.Request) {
	wsc, err := upgrader.Upgrade(w, r, nil)
	if err != nil { // the upgrade already answered
		return
	}
	sc := &streamConn{
		srv:  s,
		ws:   wsc,
		send: make(chan streamFrame, sendQueueSize),
		done: make(chan struct{}),
		subs: make(map[string]*streamSubscription),
	}
	notices := make(chan []byte, noticeQueue)
	sc.noticeCancel = s.fleet.OnNotice(func(frame []byte) {
		select {
		case notices <- frame:
		default: // a stalled browser drops its own toast, the conn stays open
		}
	})
	go sc.writePump(notices)
	sc.readPump()
}

// fail tears the connection down once, every blocked path unwinds through it.
func (sc *streamConn) fail() {
	sc.once.Do(func() {
		if sc.noticeCancel != nil {
			sc.noticeCancel()
		}
		close(sc.done)
		_ = sc.ws.Close()
	})
}

// deliver queues a connection-level frame: notices, errors and the like. It
// blocks until the write pump accepts it or the conn dies.
func (sc *streamConn) deliver(frame []byte) {
	select {
	case sc.send <- streamFrame{data: frame}:
	case <-sc.done:
	}
}

// deliverFrame queues one subscription's frame, released when its sink
// retires so a forwarder parked on a full queue never holds the unsubscribe.
// It runs on each subscription's forwarder, so one stalled session never
// delays another. A sink already retired drops before the queue sees it.
func (sc *streamConn) deliverFrame(sink *streamSink, frame []byte) {
	if !sink.live() {
		return
	}
	select {
	case sc.send <- streamFrame{data: frame, sink: sink}:
	case <-sc.done:
	case <-sink.done:
	}
}

// readPump consumes client frames until the socket drops, then unsubscribes.
func (sc *streamConn) readPump() {
	defer sc.teardown()
	sc.ws.SetReadLimit(wsReadLimit)
	_ = sc.ws.SetReadDeadline(time.Now().Add(hbPongWait))
	sc.ws.SetPongHandler(func(string) error {
		return sc.ws.SetReadDeadline(time.Now().Add(hbPongWait))
	})

	for {
		_, raw, err := sc.ws.ReadMessage()
		if err != nil {
			return
		}
		_ = sc.ws.SetReadDeadline(time.Now().Add(hbPongWait))

		var f fleet.ClientFrame
		if err := json.Unmarshal(raw, &f); err != nil {
			sc.pushError(codeFrameBadRequest, "frame is not valid JSON", "")
			continue
		}
		switch f.Type {
		case fleet.FrameSubscribe:
			sc.subscribe(&f)
		case fleet.FrameUnsubscribe:
			sc.unsubscribe(f.SessionID)
		case fleet.FrameSync:
			sc.sync(&f)
		default:
			sc.pushError(codeFrameBadRequest, "unknown frame type "+f.Type, f.SessionID)
		}
	}
}

// subscribe registers the connection on one session's stream. A repeat
// subscribe re-syncs instead of stacking a second seat on the same pane.
func (sc *streamConn) subscribe(f *fleet.ClientFrame) {
	if f.SessionID == "" {
		sc.pushError(codeFrameBadRequest, "subscribe needs a sessionId", "")
		return
	}
	sc.mu.Lock()
	if _, tracked := sc.subs[f.SessionID]; tracked {
		sc.mu.Unlock()
		sc.sync(f)
		return
	}

	sink := newStreamSink()
	sub, err := sc.srv.fleet.Subscribe(f.SessionID, func(frame []byte) {
		sc.deliverFrame(sink, frame)
	}, sc.fail)
	if err != nil {
		sc.mu.Unlock()
		code := "unknown_session"
		if !errors.Is(err, fleet.ErrUnknownSession) {
			code = "subscribe_failed"
		}
		sc.pushError(code, "", f.SessionID)
		return
	}
	sc.subs[f.SessionID] = &streamSubscription{sub: sub, sink: sink}
	sc.mu.Unlock()
}

func (sc *streamConn) unsubscribe(sessionID string) {
	if sessionID == "" {
		sc.pushError(codeFrameBadRequest, "unsubscribe needs a sessionId", "")
		return
	}
	sc.mu.Lock()
	tracked := sc.subs[sessionID]
	delete(sc.subs, sessionID)
	sc.mu.Unlock()
	// retired first: a frame of this subscription already queued for the
	// socket drops there, never behind a replacement's init
	if tracked != nil {
		tracked.sink.retire()
	}
	var sub *fleet.Subscription
	if tracked != nil {
		sub = tracked.sub
	}
	sc.srv.fleet.Unsubscribe(sub) // nil when the client unsubscribes an unknown session
}

// sync re-pushes one subscription's init so a client can rebuild in place.
func (sc *streamConn) sync(f *fleet.ClientFrame) {
	if f.SessionID == "" {
		sc.pushError(codeFrameBadRequest, "sync needs a sessionId", "")
		return
	}
	sc.mu.Lock()
	tracked := sc.subs[f.SessionID]
	sc.mu.Unlock()
	if tracked == nil {
		sc.pushError("not_subscribed", "", f.SessionID)
		return
	}
	sc.srv.fleet.Resync(tracked.sub)
}

// pushError queues one error frame, the connection stays open. SessionID may
// be empty for frame-level refusals that name no session.
func (sc *streamConn) pushError(code, message, sessionID string) {
	frame, _ := json.Marshal(fleet.ErrorFrame{
		Type: fleet.FrameError, SessionID: sessionID, Code: code, Message: message,
	})
	sc.deliver(frame)
}

// teardown releases every subscription when the read loop ends.
func (sc *streamConn) teardown() {
	sc.fail()
	sc.mu.Lock()
	subs := bulk.MapValuesSlice(sc.subs)
	sc.subs = make(map[string]*streamSubscription)
	sc.mu.Unlock()
	for _, tracked := range subs {
		tracked.sink.retire()
	}
	for _, tracked := range subs {
		sc.srv.fleet.Unsubscribe(tracked.sub)
	}
}

// writeFrame sends one frame under the write deadline.
func (sc *streamConn) writeFrame(frame []byte) error {
	_ = sc.ws.SetWriteDeadline(time.Now().Add(wsWriteWait))
	return sc.ws.WriteMessage(websocket.TextMessage, frame)
}

// writePump owns the socket's writes: subscriber frames, broadcast notices
// and the heartbeat.
func (sc *streamConn) writePump(notices <-chan []byte) {
	ticker := time.NewTicker(hbPingEvery)
	defer func() {
		ticker.Stop()
		sc.fail()
	}()
	heartbeat, _ := json.Marshal(fleet.HeartbeatFrame{Type: fleet.FrameHeartbeat}) // constant frame
	for {
		select {
		case <-sc.done:
			return
		case item := <-sc.send:
			if item.sink != nil && !item.sink.live() {
				continue // its subscription retired while the frame sat queued
			}
			if err := sc.writeFrame(item.data); err != nil {
				return
			}
		case frame := <-notices:
			if err := sc.writeFrame(frame); err != nil {
				return
			}
		case <-ticker.C:
			if err := sc.writeFrame(heartbeat); err != nil {
				return
			}
			// also pings the protocol: browsers pong, surfacing half-opens for free
			_ = sc.ws.WriteControl(websocket.PingMessage, nil, time.Now().Add(wsWriteWait))
		}
	}
}
