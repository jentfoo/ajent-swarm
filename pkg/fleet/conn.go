package fleet

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync/atomic"
	"time"

	"github.com/jentfoo/ajent/pkg/client"
	"github.com/jentfoo/ajent/pkg/ctl"
)

// holderName is the seat name swarm claims on sessions it spawned, so a
// refusal naming it always means this service.
const holderName = "swarm"

// errShuttingDown answers calls racing an actor's teardown.
var errShuttingDown = errors.New("session is shutting down")

// Backoff bounds for one actor's redial loop. Bounded delay, unbounded
// attempts: the manager stops actors whose record leaves discovery.
const (
	dialBackoffBase = 500 * time.Millisecond
	dialBackoffMax  = 8 * time.Second

	// backfillWait covers state.get plus a full transcript read, big files
	// need more than one call budget.
	backfillWait = 30 * time.Second

	mailboxDepth = 1024
)

// protocolMismatchText matches client.Dial's version refusal, which carries no
// sentinel error. A mismatch is a per-session error for viewers to render,
// never a global failure.
const protocolMismatchText = "speaks control protocol"

type actorKey struct {
	sessionID string
	token     string
}

// digestFacts carries one live session's progress and dialog facts shared by
// the listing row and the attention row: what holds input and how the last
// turn ended, one line each so a focus queue renders reasons without
// subscribing to the stream.
type digestFacts struct {
	SessionID        string `json:"sessionId"`
	PID              int    `json:"pid,omitempty"`
	OpenInteractions int    `json:"openInteractions"`
	Running          bool   `json:"running"`
	Spinning         bool   `json:"spinning,omitempty"`
	Idle             bool   `json:"idle"`
	LastTurnEnd      int64  `json:"lastTurnEnd,omitempty"` // unix milliseconds

	OpenToolCalls int `json:"openToolCalls,omitempty"` // tool.start seen, tool.result not yet

	DialogID     uint64 `json:"dialogId,omitempty"`     // oldest open dialog
	DialogPrompt string `json:"dialogPrompt,omitempty"` // its prompt, one line
	DialogAt     int64  `json:"dialogAt,omitempty"`     // when swarm first saw it, unix ms
	LastStop     string `json:"lastStop,omitempty"`     // stop reason of the last turn
	LastStopErr  string `json:"lastStopErr,omitempty"`  // transport or context failure
	Activity     string `json:"activity,omitempty"`     // top activity row, one line

	Parked       int    `json:"parked,omitempty"`       // prompts parked for the next idle point
	ParkedPrompt string `json:"parkedPrompt,omitempty"` // oldest one's text, one line
	ParkedAt     int64  `json:"parkedAt,omitempty"`     // when the oldest parked, unix ms

	// Chain facts folded in at read time, never actor state: the registry
	// owns them and spans actor churn. One id per role.
	ChainedOn       string `json:"chainedOn,omitempty"`       // parent session id this session waits on
	ChainedOnID     string `json:"chainedOnId,omitempty"`     // that link's chain id
	ChainedOnFailed bool   `json:"chainedOnFailed,omitempty"` // that link failed inside its notice window
	DeliveringTo    string `json:"deliveringTo,omitempty"`    // child session id this session feeds
	DeliveringID    string `json:"deliveringId,omitempty"`    // that link's chain id
	ChainFailure    string `json:"chainFailure,omitempty"`    // fresh failure cause, both endpoints carry it
	ChainHold       bool   `json:"chainHold,omitempty"`       // the outbound chain waits out this session's failed turn

	// Group facts folded in at read time, never actor state. Color is a palette
	// index, 1..8, and 0 means no group, which keeps omitempty honest.
	GroupID    string `json:"groupId,omitempty"`
	GroupName  string `json:"groupName,omitempty"`
	GroupColor int    `json:"groupColor,omitempty"`

	// one-shot (cli prompted) run
	Oneshot bool `json:"oneshot,omitempty"`
}

// busyAt reports the session's newest busy moment: now while a turn runs or a
// tool call awaits its result, otherwise the last turn end. A dialog pauses
// that work mid-flight for an answer, and long waits read as idle once the
// pause itself ages past the gate window. Until then the moment the dialog
// opened still counts as activity, so brief approvals never make an active
// provider look quiet. A tool wait has nobody's answer to speed it up, so it
// holds the gate however long it takes, unless the tool itself sits at a
// dialog. Zero means no known activity.
func (f digestFacts) busyAt() time.Time {
	if f.Running || f.Spinning || f.OpenToolCalls > 0 {
		if f.DialogAt > 0 { // work paused at a dialog was demonstrably active when it opened
			return time.UnixMilli(f.DialogAt)
		}
		return time.Now()
	}
	if f.LastTurnEnd > 0 {
		return time.UnixMilli(f.LastTurnEnd)
	}
	return time.Time{}
}

// openDialog is one open dialog's snapshot fact for the attention fold: the
// acknowledgment ledger settles per dialog, so a row carries every open one.
type openDialog struct {
	id     uint64
	prompt string // one line
	at     int64  // when swarm first saw it, unix ms
}

// Status is one row of the fleet listing: what the manager knows about an
// instance's session without subscribing to its stream.
type Status struct {
	digestFacts

	Name       string `json:"name,omitempty"`
	Title      string `json:"title,omitempty"` // stored display title, preferred for labels
	Workspace  string `json:"workspace,omitempty"`
	Model      string `json:"model,omitempty"`
	State      string `json:"state"` // one of the Child* constants
	Detail     string `json:"detail,omitempty"`
	SeatHeld   bool   `json:"seatHeld"`
	SeatHolder string `json:"seatHolder,omitempty"`
	SeatOurs   bool   `json:"seatOurs"`
	Queued     int    `json:"queued"`             // prompts waiting in the session's queue
	ExitedAt   int64  `json:"exitedAt,omitempty"` // unix ms, ended sessions

	// Spawn facts for children swarm launched: empty fields mean external or
	// unknown. ExitCode appears once reaped, negative when a signal ended it,
	// LogTail carries ajent's own failure hints for a reopen affordance.
	SpawnedBy string `json:"spawnedBy"`
	Argv      string `json:"argv,omitempty"`
	LogPath   string `json:"logPath,omitempty"`
	ExitCode  *int   `json:"exitCode,omitempty"`
	LogTail   string `json:"logTail,omitempty"`
	// Launch options as spawned, so a manual resume or a rebuild relaunches
	// the same way. Empty for externals and rows written before the columns.
	LaunchMode    string `json:"launchMode,omitempty"`
	LaunchTarget  string `json:"launchTarget,omitempty"`
	CommandPrefix string `json:"commandPrefix,omitempty"`

	served      bool         // the actor attached at least once, so view facts are real
	hadActivity bool         // a message entry committed or the session gained a name
	dialogs     []openDialog // open dialogs, oldest first, for the attention fold
	spawnPID    int          // spawned child pid resolved at attach, 0 when not a swarm child
}

// serving reports whether the row carries live view facts: the actor
// attached at least once and the session has not exited. Every best-effort
// feed filters on it.
func (st *Status) serving() bool { return st.served && st.State != ChildExited }

// emptyRun reports whether the row proves a run ajent dropped at exit: the
// actor served and observed no message entry and no session name.
func (st *Status) emptyRun() bool { return st.served && !st.hadActivity }

// actorMsg is one mailbox message, the actor goroutine owns everything else.
type actorMsg interface{}

type msgUpstream struct {
	gen uint64
	ev  ctl.Event
}

type msgAttach struct{ sub *subscription }

type msgDetach struct{ sub *subscription }

type msgSync struct{ sub *subscription }

type msgTakeControl struct{ reply chan error }

type msgStop struct{ reply chan error }

type msgEntries struct {
	before string
	limit  int
	reply  chan entriesPage
}

// rewindSource carries what a transcript-tree read needs beside the live head.
type rewindSource struct {
	head string // current branch tip from the reconciled view
	path string // transcript file the hello named
	ok   bool   // a view exists to take the head from
}

// entriesPage answers one paging request.
type entriesPage struct {
	entries []ctl.Entry
	cursor  string
}

// sessionActor is the per-instance goroutine: dial, seat policy, backfill,
// watermark machine and fanout, all sequenced through its mailbox. The view
// and connection state never touch a lock.
type sessionActor struct {
	mgr    *Manager
	key    actorKey
	inst   ctl.Instance // discovery record at spawn, hello refreshes the pid
	log    *slog.Logger
	ctx    context.Context
	cancel context.CancelFunc

	mailbox chan actorMsg
	hub     *hub
	// status is read off the actor goroutine, every actor stores a status
	// before it becomes reachable through the manager
	status atomic.Pointer[Status]
	// oneshot: seeded from the discovery record, confirmed from hello, atomic
	// for off-actor readers
	oneshot atomic.Bool

	done chan struct{}

	// actor-goroutine-confined state below
	// conn is set only once prepare succeeds and cleared by closeConn
	conn       *client.Conn
	transcript string // transcript file this instance's hello named
	spawnPID   int    // spawned child pid resolved at attach, 0 when not a swarm child
	gen        uint64 // connection generation, stale messages drop by it
	view       *view
	pending    map[*subscription]struct{} // subscribers waiting for the first backfill
	state      string
	detail     string
	backoff    time.Duration

	// recall ledger: recorded submits awaiting their committed entry, keyed by
	// pendingId with arrival order beside it for bounded eviction
	recallIDs   map[string]int64
	recallOrder []string

	// set while a submit landed upstream with the first prompt still unknown: its committed
	// entry may land after a queued line, so no queued line may claim the title
	firstPromptSent bool

	// prompts parked until the provider quiets down, plus the flush timer. a release or reconnect
	// raises the busy floor: the turn it starts is not observable yet and a drop may hide one
	parked    []parkedSubmit
	parkTimer *time.Timer
	busyFloor time.Time
}

func newSessionActor(mgr *Manager, inst ctl.Instance) *sessionActor {
	a := &sessionActor{
		mgr:       mgr,
		key:       actorKey{sessionID: inst.SessionID, token: inst.Token},
		inst:      inst,
		log:       mgr.log.With("session", inst.Label(), "pid", inst.PID),
		mailbox:   make(chan actorMsg, mailboxDepth),
		hub:       &hub{subs: make(map[int64]*subscription)},
		pending:   make(map[*subscription]struct{}),
		recallIDs: make(map[string]int64),
		done:      make(chan struct{}),
		state:     ChildReconnecting,
		backoff:   mgr.dialBackoffBase,
	}
	a.oneshot.Store(inst.Oneshot)
	a.ctx, a.cancel = context.WithCancel(mgr.ctx)
	a.refreshStatus()
	return a
}

// run drives one instance until the manager stops it or its session exits.
func (a *sessionActor) run() {
	defer close(a.done)
	defer a.abandonParks() // parked lines outlive the actor, before done closes
	for a.ctx.Err() == nil {
		if !a.connectAttempt() {
			return
		}
		a.flushPending() // adopted-and-waiting viewers attach before online is announced
		a.publishChild(ChildOnline, "")
		lost := a.serveLoop()
		if a.state == ChildExited || a.ctx.Err() != nil {
			a.idleUntilStopped()
			return
		}
		a.publishChild(ChildReconnecting, lost)
		if !a.waitBackoff() {
			return
		}
	}
}

// connectAttempt dials and prepares the followed instance, retrying under
// bounded backoff until a connection is live or the actor stops. True means
// a prepared connection is in place and the serve loop may run.
func (a *sessionActor) connectAttempt() bool {
	for {
		if a.tryConnect() {
			return true
		}
		if a.ctx.Err() != nil || !a.waitBackoff() {
			return false
		}
	}
}

// tryConnect makes one dial-and-prepare pass, reporting success. A failure
// lands in the degraded listing state with its detail.
func (a *sessionActor) tryConnect() bool {
	target := a.inst
	if a.gen > 0 { // past the first attempt, follow discovery's rule
		inst, ok := a.follow()
		if !ok {
			a.publishChild(ChildReconnecting, "waiting for the session to come back")
			return false
		}
		target = inst
	}

	conn, hello, err := client.Dial(target.Socket)
	if err != nil {
		detail := err.Error()
		if strings.Contains(detail, protocolMismatchText) {
			a.log.Warn("control protocol mismatch", "err", detail)
		} else {
			a.log.Debug("dial failed", "err", detail)
		}
		a.publishChild(ChildReconnecting, detail)
		return false
	}

	a.inst = target
	a.gen++
	gen := a.gen
	go conn.Serve(func(ev ctl.Event) { // started before any call, per the client contract
		select {
		case a.mailbox <- msgUpstream{gen: gen, ev: ev}:
		default:
			conn.Close() // wedged actor: fail open, reconnect resyncs
		}
	})

	if err := a.prepare(conn, hello); err != nil {
		conn.Close()
		a.publishChild(ChildReconnecting, err.Error())
		return false
	}
	a.conn = conn // committed past prepare: a failed dial must never read as live
	a.backoff = a.mgr.dialBackoffBase
	return true
}

// follow re-resolves the instance to dial through Followable's rule: the same
// token while it serves, else a sole surviving instance of the session.
func (a *sessionActor) follow() (ctl.Instance, bool) {
	live, err := a.mgr.discover()
	if err != nil {
		a.log.Debug("discovery failed", "err", err)
		return ctl.Instance{}, false
	}
	cands := client.Followable(live, a.key.sessionID, a.key.token)
	if len(cands) == 0 {
		return ctl.Instance{}, false
	}
	return cands[0], true
}

// prepare claims the seat per policy and seeds the view from backfill.
func (a *sessionActor) prepare(conn *client.Conn, hello ctl.Hello) error {
	a.inst.PID = hello.PID
	// the spawn resolves at attach, while the prefix's group is up: the exit
	// stamp and the settle proof later compare this pid alone
	if cp := a.mgr.spawnedChild(a.inst.PID); cp != nil {
		a.spawnPID = cp.rec.PID
	}
	a.transcript = hello.TranscriptPath
	a.oneshot.Store(a.inst.Oneshot || (!hello.Interactive && !hello.Serve))
	// the pid changed hands: the listing and the park arbitration read it
	// before online publishes
	a.refreshStatus()
	// spawned by swarm: force-claim as holder swarm, never a one-shot
	owned := a.mgr.ownedInstance(a.inst) && !a.oneshot.Load()
	if owned {
		cctx, cancel := a.callWait()
		defer cancel()
		if _, err := conn.ClaimSeat(cctx, holderName, true); err != nil {
			return fmt.Errorf("force claim seat: %w", err)
		}
	}

	bctx, bcancel := context.WithTimeout(a.ctx, backfillWait)
	defer bcancel()
	snap, branch, watermark, err := conn.Backfill(bctx)
	if err != nil {
		// serve mode always records: a missing transcript reports, not renders
		return fmt.Errorf("backfill: %w", err)
	}

	a.view = buildView(snap, branch, watermark)
	if owned {
		a.view.seat = ctl.SeatState{Held: true, Holder: holderName, Yours: true}
	}
	// resumed first prompts predate the stream, only backfill ever sees them
	a.mgr.maybeNameSession(a)
	a.recallBackfill(snap, branch) // a drop may have overrun a tracked submit's commit
	// the session's stored parks join this queue when this actor is the twin
	// commands route to, else they move to that twin
	a.restoreParks(a.mgr.claimRestoredParks(a))
	a.nameFromParked() // the queue's oldest prompt names like a park press would
	if len(a.parked) > 0 {
		// a drop may hide this session's true last turn end: parks wait one
		// full window past reconnect before they may flush
		a.busyFloor = time.Now()
	}
	a.schedulePark() // parked lines from before the drop resume waiting
	return nil
}

// serveLoop applies events and serves subscribers while the connection lives,
// returning what it knows about why the connection ended.
func (a *sessionActor) serveLoop() string {
	done := a.conn.Done()
	for {
		select {
		case <-done:
			a.drainUpstream() // events decoded before the close still apply
			if a.state == ChildExited {
				return ""
			}
			err := a.conn.Err()
			a.closeConn()
			if err == nil {
				return "connection lost"
			}
			return err.Error()
		case <-a.ctx.Done():
			a.closeConn()
			return ""
		case m := <-a.mailbox:
			a.handle(m)
			if a.state == ChildExited && a.conn == nil {
				return "" // session.exit closed the connection under us
			}
		}
	}
}

// drainUpstream applies every event already delivered for the live generation.
// Serve stops before Done closes, so this pass is deterministic: a queued
// session.exit marks the clean end no matter which select arm won the race.
func (a *sessionActor) drainUpstream() {
	for {
		select {
		case m := <-a.mailbox:
			a.handle(m)
		default:
			return
		}
	}
}

// current reports whether gen names the prepared connection still in place,
// the only connection whose decoded events apply.
func (a *sessionActor) current(gen uint64) bool { return gen == a.gen && a.conn != nil }

// idleUntilStopped keeps serving subscribers with the final view after a clean
// exit, tracking ends when the manager sees the record leave discovery.
func (a *sessionActor) idleUntilStopped() {
	for {
		select {
		case <-a.ctx.Done():
			return
		case m := <-a.mailbox:
			a.handle(m)
		}
	}
}

// handle runs one mailbox message on the actor goroutine.
func (a *sessionActor) handle(m actorMsg) {
	switch msg := m.(type) {
	case msgUpstream:
		if a.current(msg.gen) {
			a.applyEvent(msg.ev)
		}
	case msgAttach:
		a.attachSub(msg.sub)
	case msgDetach:
		a.hub.detach(msg.sub)
		delete(a.pending, msg.sub)
	case msgSync:
		if a.hub.has(msg.sub.id) {
			msg.sub.publishFrame(a.buildInit())
		} else {
			msg.sub.publishFrame(mustJSON(ErrorFrame{
				Type: FrameError, SessionID: msg.sub.sessionID, Code: "not_subscribed",
			}))
		}
	case msgTakeControl:
		a.handleTakeControl(msg)
	case msgStop:
		a.handleStop(msg)
	case msgEntries:
		page := entriesPage{entries: []ctl.Entry{}}
		if a.view != nil {
			page.entries, page.cursor = a.view.pageEntries(msg.before, msg.limit)
		}
		msg.reply <- page
	case msgSubmit:
		a.handleSubmit(msg)
	case msgParkSubmit:
		a.handleParkSubmit(msg)
	case msgParkRecall:
		a.handleParkRecall(msg)
	case msgRestoreParks:
		a.handleRestoreParks(msg.rows)
	case msgPullParks:
		a.handleRestoreParks(a.mgr.takeRestoredParks(a.key.sessionID))
	case msgParkRehome:
		a.rehomeParked(msg.to)
	case msgParkDue:
		a.handleParkDue()
	case msgNameQueued: // the gate reads actor state, so the kick rides the mailbox
		if a.firstPromptOpen() {
			a.mgr.maybeNameSessionFrom(a, msg.prompt)
		}
	case msgInterrupt:
		a.handleInterrupt(msg)
	case msgModeCycle:
		a.handleModeCycle(msg)
	case msgRewind:
		a.handleRewind(msg)
	case msgResolve:
		a.handleResolve(msg)
	case msgRecall:
		a.handleRecall(msg)
	case msgAgentsList:
		a.handleAgentsList(msg)
	case msgAgentsStop:
		a.handleAgentsStop(msg)
	case msgSnapshot:
		a.handleSnapshot(msg)
	case msgSnapshotModels:
		a.handleModels(msg)
	case msgSnapshotModelSet:
		a.handleModelSet(msg)
	case msgSnapshotTools:
		a.handleToolsSet(msg)
	case msgSnapshotSettings:
		a.handleSettings(msg)
	case msgSnapshotSettingSet:
		a.handleSettingSet(msg)
	case msgRewindSource:
		src := rewindSource{path: a.transcript, ok: a.view != nil}
		if a.view != nil {
			src.head = a.view.head
		}
		msg.reply <- src
	}
}

// applyEvent reconciles one upstream event into the view and fans it out.
// Subscribers receive only what the view accepts: an event at or below the
// watermark is already folded into the state the last init carried, and an
// init resets the client watermark, so a replay would reapply stale facts.
func (a *sessionActor) applyEvent(ev ctl.Event) {
	exited := ev.Name == ctl.EventSessionExit // always last before close
	if a.view != nil && a.view.apply(ev) {
		a.hub.publishEvent(a.key.sessionID, ev)
	}
	if exited {
		var d ctl.SessionExitData
		_ = ev.Decode(&d)
		a.exit(d.Reason) // ends the run even when the watermark drops it
		return
	}
	a.refreshStatus()
	if ev.Name == ctl.EventEntryAppend { // the first prompt may name the session
		if a.view != nil && a.view.firstPrompt != "" {
			a.firstPromptSent = false // the first prompt is known, the wait ends
		}
		a.mgr.maybeNameSession(a)
	}
	a.recallObserve(ev) // a tracked submit's row resolves or withholds here
	a.chainDropped(ev)  // a chain's final row resolves instead of vanishing
}

// attachSub registers one subscriber with the current state: init first, then
// the lifecycle frame telling it which epoch it joined. Before the first
// backfill completes there is nothing to serve, so the subscriber waits in
// pending and flushes once the view exists.
func (a *sessionActor) attachSub(sub *subscription) {
	if a.view == nil {
		a.pending[sub] = struct{}{}
		return
	}
	var child *ChildFrame
	if a.state != ChildOnline {
		child = &ChildFrame{
			Type: FrameChild, SessionID: a.key.sessionID, State: a.state, Detail: a.detail,
		}
	}
	if sub.greet(a.buildInit(), child) { // retired mid-attach: its next host owns it now
		sub.fireDrop()
		return
	}
	a.hub.attach(sub)
}

// flushPending serves everyone who subscribed before the first backfill.
func (a *sessionActor) flushPending() {
	for sub := range a.pending {
		if sub.greet(a.buildInit(), nil) { // retired while waiting: its next host owns it
			sub.fireDrop()
			continue
		}
		a.hub.attach(sub)
	}
	a.pending = make(map[*subscription]struct{})
}

// buildInit encodes the subscribe answer from the reconciled view. A reaped
// process's exit rides along: the reaper published it once before this
// subscriber attached, and a watcher rebuilding after a lost frame must still
// conclude from the real end.
func (a *sessionActor) buildInit() []byte {
	entries, cursor := a.view.initTail()
	init := InitFrame{
		Type:      FrameInit,
		SessionID: a.key.sessionID,
		PID:       a.inst.PID,
		State:     a.serveState(),
		Entries:   entries,
		Cursor:    cursor,
	}
	a.mgr.mu.Lock()
	if cp := a.mgr.childBySession[a.key.sessionID]; cp != nil &&
		!cp.rec.ExitedAt.IsZero() && cp.rec.spawned(a.inst.PID) {
		init.ExitCode, init.ExitNote = cp.rec.ExitCode, cp.rec.ExitNote
	}
	a.mgr.mu.Unlock()
	return mustJSON(init)
}

// handleTakeControl issues one force claim on user command, seat policy never
// force-takes on its own, so two controllers cannot steal in a loop.
func (a *sessionActor) handleTakeControl(msg msgTakeControl) {
	if !a.ready() {
		msg.reply <- notReady()
		return
	}
	cctx, cancel := a.callWait()
	defer cancel()
	if _, err := a.conn.ClaimSeat(cctx, holderName, true); err != nil {
		msg.reply <- err // seat-held keeps its holder name for the UI
		return
	}
	a.view.seat = ctl.SeatState{Held: true, Holder: holderName, Yours: true}
	a.refreshStatus()
	msg.reply <- nil
}

// handleStop ends the session through its own front door: a one-shot's
// interrupt (the aborted turn ends the run), else /exit behind the seat
// check. A held seat surfaces as seat-held, never displaced.
func (a *sessionActor) handleStop(msg msgStop) {
	if !a.ready() {
		// uncoded on purpose: StopSession then falls back to signals for children
		msg.reply <- errors.New("session is not connected")
		return
	}
	cctx, cancel := a.callWait()
	defer cancel()
	if a.oneshot.Load() {
		_, err := a.conn.Interrupt(cctx)
		msg.reply <- err
		return
	}
	if err := a.ensureWriteSeat(); err != nil {
		msg.reply <- err // seat-held names its holder
		return
	}
	msg.reply <- a.conn.Submit(cctx, ctl.SubmitParams{Line: stopLine})
}

// exit marks the clean end of a session run.
func (a *sessionActor) exit(reason string) {
	if a.state == ChildExited {
		return
	}
	a.clearParked() // nothing can flush past an exit
	a.closeConn()
	a.publishChild(ChildExited, reason)
	if a.view != nil && !a.view.hadActivity() && a.spawnPID != 0 {
		a.mgr.mu.Lock()
		a.mgr.markEmptyRunLocked(a.spawnPID) // ajent drops empty transcripts at exit
		a.mgr.mu.Unlock()
	}
	a.log.Info("session exited", "reason", reason)
}

// publishChild records and fans out one lifecycle transition. Repeats of the
// same degraded state stay quiet, the listing's detail covers progress.
func (a *sessionActor) publishChild(state, detail string) {
	if state != ChildOnline && a.state == state && a.detail == detail {
		return
	}
	a.state = state
	a.detail = detail
	a.hub.publishChild(ChildFrame{
		Type: FrameChild, SessionID: a.key.sessionID, State: state, Detail: detail,
	})
	a.refreshStatus()
}

// waitBackoff sleeps one backoff step, false means stop.
func (a *sessionActor) waitBackoff() bool {
	timer := time.NewTimer(a.backoff)
	defer timer.Stop()
	for {
		select {
		case <-a.ctx.Done():
			return false
		case <-timer.C:
			a.backoff = min(a.backoff*2, a.mgr.dialBackoffMax)
			return true
		case m := <-a.mailbox:
			a.handle(m)
		}
	}
}

func (a *sessionActor) closeConn() {
	if a.conn != nil {
		a.conn.Close() // releases any held seat upstream
		a.conn = nil
	}
}

// refreshStatus republishes the listing row from current state.
func (a *sessionActor) refreshStatus() {
	st := &Status{
		digestFacts: digestFacts{SessionID: a.key.sessionID, PID: a.inst.PID, Oneshot: a.oneshot.Load()},
		State:       a.state,
		Detail:      a.detail,
		spawnPID:    a.spawnPID,
	}
	if a.view != nil {
		st.served = true // the listing and attention feeds only trust a seeded view
		st.hadActivity = a.view.hadActivity()
		st.Name = a.view.session.Name
		st.Workspace = a.view.workspace
		st.Model = a.view.model.Key
		st.SeatHeld = a.view.seat.Held
		st.SeatHolder = a.view.seat.Holder
		st.SeatOurs = a.view.seat.Yours
		st.Running = a.view.running
		st.Idle = a.view.idle
		st.Spinning = a.view.spinning
		st.OpenToolCalls = len(a.view.openToolCalls)
		st.Queued = len(a.view.queuedRows)
		st.OpenInteractions = len(a.view.interactions)
		st.LastTurnEnd = a.view.lastTurnEnd
		st.dialogs = a.view.openDialogs()
		if len(st.dialogs) > 0 && st.dialogs[0].id != 0 {
			st.DialogID = st.dialogs[0].id
			st.DialogPrompt = st.dialogs[0].prompt
			st.DialogAt = st.dialogs[0].at
		}
		st.LastStop = a.view.lastStop
		st.LastStopErr = digestText(a.view.lastStopErr)
		st.Activity = digestText(a.view.activityPreview())
		if len(a.parked) > 0 {
			st.Parked = len(a.parked)
			st.ParkedPrompt = parkPreview(a.parked)
			st.ParkedAt = a.parked[0].queuedAt.UnixMilli()
		}
	}
	if st.Name == "" {
		st.Name = a.inst.SessionName
	}
	if st.Workspace == "" {
		st.Workspace = a.inst.Workspace
	}
	a.status.Store(st)
}

// mailboxCall sends one request to the actor and awaits its reply, bounded
// by ctx. build constructs the message around a fresh reply channel.
func mailboxCall[T any](ctx context.Context, a *sessionActor, build func(chan T) actorMsg) (T, error) {
	reply := make(chan T, 1)
	select {
	case a.mailbox <- build(reply):
	case <-ctx.Done():
		var zero T
		return zero, ctx.Err()
	case <-a.done:
		var zero T
		return zero, errShuttingDown
	}
	select { // a queued reply wins outright over a racing cancel
	case v := <-reply:
		return v, nil
	default:
	}
	select {
	case v := <-reply:
		return v, nil
	case <-ctx.Done():
		var zero T
		return zero, ctx.Err()
	case <-a.done: // an exit path can orphan the queued call unreplied
		select { // a reply sent just before shutdown still counts
		case v := <-reply:
			return v, nil
		default:
		}
		var zero T
		return zero, errShuttingDown
	}
}
