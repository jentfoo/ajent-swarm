package fleet

import (
	"context"
	"slices"
	"time"

	"github.com/jentfoo/ajent/pkg/command"
	"github.com/jentfoo/ajent/pkg/ctl"
	"github.com/jentfoo/ajent/pkg/session"
)

// Park bounds: both idle gates share one busy rule, the park window is just
// shorter than the scheduler's job hold, and the cap bounds a burst of queue
// presses.
const (
	parkIdleWindow = time.Minute
	maxParked      = 32
)

// ParkedPrompt is one parked submit as the store sees it.
type ParkedPrompt struct {
	ID        int64 // store-assigned row id, zero before the first save
	SessionID string
	Line      string
	PendingID string
	QueuedAt  time.Time
}

// ParkStore persists parked prompts per session, so lines queued for an idle
// point survive service restarts and rejoin the re-adopted session's actor.
type ParkStore interface {
	// SavePark inserts one row and returns its store-assigned id.
	SavePark(ctx context.Context, p ParkedPrompt) (int64, error)
	// DeletePark removes one row by id, unknown ids stay clean.
	DeletePark(ctx context.Context, id int64) error
	// ClearParks removes every parked prompt of one session.
	ClearParks(ctx context.Context, sessionID string) error
	// LoadParks returns every stored row oldest first.
	LoadParks(ctx context.Context) ([]ParkedPrompt, error)
}

// parkedSubmit is one prompt line parked until its session's provider quiets
// down. id is the store row once persisted, zero while ephemeral or unsaved.
type parkedSubmit struct {
	id       int64
	params   ctl.SubmitParams
	queuedAt time.Time
}

type msgParkSubmit struct {
	params ctl.SubmitParams
	reply  chan error
}

type msgParkRecall struct {
	pendingID string // empty pops the newest park
	reply     chan cmdParkRecall
}

// msgRestoreParks hands parked rows onto an actor: rows carried directly, or
// the session's stored rows pulled from the manager when empty, the shape a
// rebind's kick sends.
type msgRestoreParks struct {
	rows []parkedSubmit // empty pulls the session's stored rows instead
}

// msgParkRehome asks one twin to move its parked queue onto the twin the
// manager picked for the session.
type msgParkRehome struct {
	to actorKey
}

// cmdParkRecall carries the popped parked prompt, ok is false when nothing
// parked matches.
type cmdParkRecall struct {
	params ctl.SubmitParams
	ok     bool
	err    error
}

// msgParkDue is the park timer's tick.
type msgParkDue struct{}

// handleParkSubmit parks one prompt line for its provider's next quiet
// point. A one-shot has no idle point, so it refuses.
func (a *sessionActor) handleParkSubmit(msg msgParkSubmit) {
	if !a.ready() {
		msg.reply <- notReady()
		return
	}
	if a.oneshot.Load() {
		msg.reply <- ctl.Errf(ctl.CodeUnavailable,
			"one-shot run: prompts steer its running turn, nothing waits for an idle point")
		return
	}
	if len(a.parked) >= maxParked {
		msg.reply <- ctl.Errf(ctl.CodeBadRequest, "too many prompts queued for this session")
		return
	}
	msg.reply <- nil // the park itself cannot fail past this point
	a.parked = append(a.parked, parkedSubmit{params: msg.params, queuedAt: time.Now()})
	a.savePark(&a.parked[len(a.parked)-1])
	a.refreshStatus()
	a.schedulePark()
	// a first prompt can sit parked: the queue's oldest park names the title
	// now instead of waiting for a run minutes away, a prompt accepted upstream keeps the title
	a.nameFromParked()
}

// nameFromParked lets the queue's oldest prompt claim the session title while
// the first prompt is still open, the rule every park press applies, so parks
// rejoining after a restart keep their place in line.
func (a *sessionActor) nameFromParked() {
	if !a.firstPromptOpen() {
		return
	}
	for _, row := range a.parked {
		if line := command.ParseLine(row.params.Line); line.Kind == command.KindPrompt {
			a.mgr.maybeNameSessionFrom(a, line.Rest)
			return
		}
	}
}

// handleParkRecall pops one parked prompt for edit-and-resubmit: the row the
// given pending id names, or the newest when the id is empty. An unknown id
// answers ok false, it never falls back to another park.
func (a *sessionActor) handleParkRecall(msg msgParkRecall) {
	if !a.ready() {
		msg.reply <- cmdParkRecall{err: notReady()}
		return
	}
	idx := len(a.parked) - 1 // the newest park by default
	if msg.pendingID != "" {
		// the newest match, like the idless form, in case a client reuses an id
		idx = -1
		for i, park := range slices.Backward(a.parked) {
			if park.params.PendingID == msg.pendingID {
				idx = i
				break
			}
		}
	}
	if idx < 0 {
		msg.reply <- cmdParkRecall{}
		return
	}
	row := a.parked[idx]
	a.parked = slices.Delete(a.parked, idx, idx+1)
	a.dropPark(row)
	msg.reply <- cmdParkRecall{params: row.params, ok: true}
	a.refreshStatus()
	a.schedulePark()
}

// modelProvider names the provider this session's flushes gate on, from its
// current model key. An unknown key gates on the whole fleet.
func (a *sessionActor) modelProvider() string {
	return ProviderOf(a.view.model.Key)
}

// schedulePark arms the flush timer off the parked lines' quiet target: the
// oldest park, the provider's busy moment or a release or reconnect floor,
// whichever is latest, plus the window. Only the actor goroutine calls this,
// always with a seeded view: a disconnected actor defers to prepare's arm.
func (a *sessionActor) schedulePark() {
	if a.parkTimer != nil {
		a.parkTimer.Stop()
		a.parkTimer = nil
	}
	if len(a.parked) == 0 {
		return
	}
	a.parkTimer = time.AfterFunc(time.Until(a.parkQuietAt()), a.parkWake)
}

// parkQuietAt is the earliest moment a flush may run: every busy moment must
// age past the park window first, whether observed on this session's
// provider, hidden by a reconnect or caused by an earlier release here. The
// shared rule behind ProviderBusyAt covers this session too.
func (a *sessionActor) parkQuietAt() time.Time {
	target := a.parked[0].queuedAt
	if at := a.mgr.ProviderBusyAt(a.modelProvider()); at.After(target) {
		target = at
	}
	if a.busyFloor.After(target) {
		target = a.busyFloor
	}
	return target.Add(a.mgr.parkWindow)
}

// parkWake lands the timer tick on the actor mailbox, a stopped actor drops it.
func (a *sessionActor) parkWake() {
	select {
	case a.mailbox <- msgParkDue{}:
	case <-a.ctx.Done():
	}
}

// handleParkDue releases the oldest parked line once this session's provider
// has been quiet for the park window and this actor wins that provider's one
// idle point. Everything behind it waits out a fresh idle point, so released
// turns never pile onto one quiet moment. A still-busy provider re-arms, a
// dropped connection waits out the reconnect (which raises the busy floor),
// an inbound chain holds until its handoff lands, and a refused line retries
// after its own fresh window.
func (a *sessionActor) handleParkDue() {
	a.parkTimer = nil
	if len(a.parked) == 0 || !a.ready() {
		return
	}
	if time.Now().Before(a.parkQuietAt()) {
		a.schedulePark()
		return
	}
	// a chained session's queue defers to its inbound link, the handoff line lands first,
	// its turn paces the flush, the hold re-arms on a fresh window so the tick never spins
	if a.mgr.chainInboundHeld(a.key.sessionID) {
		a.busyFloor = time.Now()
		a.schedulePark()
		return
	}
	// one idle point serves one release: losing the claim re-arms behind the
	// winner, a won claim spends it even on a refusal
	if !a.mgr.ClaimRelease(a.modelProvider(), a.mgr.parkWindow) {
		a.schedulePark()
		return
	}
	first := a.parked[0]
	if err := a.submitUpstream(first.params); err != nil {
		a.log.Warn("parked prompt refused at its idle point", "err", err, "parked", len(a.parked))
	} else {
		a.recordRecallSubmit(first.params)
		a.parked = a.parked[1:]
		a.dropPark(first) // the line landed, its row must not resubmit after a restart
		a.refreshStatus()
	}
	// a release's turn is not observable yet, so it counts as busy until the
	// facts catch up, a refused line retries past the same fresh window
	a.busyFloor = time.Now()
	a.schedulePark()
}

// clearParked drops every parked prompt and disarms the timer, their stored
// rows go with them: nothing can flush past an exit.
func (a *sessionActor) clearParked() {
	if len(a.parked) > 0 {
		if err := a.mgr.store.ClearParks(a.mgr.storeCtx, a.key.sessionID); err != nil {
			a.log.Warn("parked prompts not cleared", "session", a.key.sessionID, "err", err)
		}
	}
	a.parked = nil
	if a.parkTimer != nil {
		a.parkTimer.Stop()
		a.parkTimer = nil
	}
}

// savePark persists one parked line, best effort: a wedged store logs and
// leaves the in-memory queue authoritative.
func (a *sessionActor) savePark(row *parkedSubmit) {
	id, err := a.mgr.store.SavePark(a.mgr.storeCtx, ParkedPrompt{
		SessionID: a.key.sessionID,
		Line:      row.params.Line,
		PendingID: row.params.PendingID,
		QueuedAt:  row.queuedAt,
	})
	if err != nil {
		a.log.Warn("parked prompt not persisted", "session", a.key.sessionID, "err", err)
		return
	}
	row.id = id
}

// dropPark removes one flushed or recalled line's stored row, so a restart
// never resubmits it. Best effort: a lost delete resubmits the line once.
func (a *sessionActor) dropPark(row parkedSubmit) {
	if row.id == 0 {
		return
	}
	if err := a.mgr.store.DeletePark(a.mgr.storeCtx, row.id); err != nil {
		a.log.Warn("parked prompt not removed", "session", a.key.sessionID, "err", err)
	}
}

// restoreParks rejoins parked lines onto this actor's queue, oldest first:
// rows stored before the last restart, a rebind's moved rows, or a queue a
// twin handed over. One-shot runs refuse parks and an exited run flushes
// nothing, so their rows drop instead.
func (a *sessionActor) restoreParks(rows []parkedSubmit) {
	if len(rows) == 0 {
		return
	}
	if a.oneshot.Load() || a.state == ChildExited {
		for _, row := range rows {
			a.dropPark(row)
		}
		return
	}
	a.parked = append(a.parked, rows...)
	// merges keep the oldest first, the order the flush and the recall pop
	slices.SortStableFunc(a.parked, func(x, y parkedSubmit) int { return x.queuedAt.Compare(y.queuedAt) })
	a.log.Info("parked prompts restored", "session", a.key.sessionID, "count", len(rows))
}

// handleRestoreParks applies a rebind's moved parks or a rehome's queue onto a
// live actor. A still-connecting actor holds them in memory: prepare raises
// the floor and arms the flush once the view exists.
func (a *sessionActor) handleRestoreParks(msg msgRestoreParks) {
	rows := msg.rows
	if len(rows) == 0 { // the pull form: a rebind moved rows onto this session
		rows = a.mgr.takeRestoredParks(a.key.sessionID)
	}
	a.restoreParks(rows)
	if !a.ready() {
		return
	}
	if len(a.parked) > 0 {
		// the restore may hide provider activity the queue never saw: the fresh
		// floor waits one full window before any of it flushes
		a.busyFloor = time.Now()
	}
	a.nameFromParked()
	a.refreshStatus()
	a.schedulePark()
}

// rehomeParked hands this actor's whole parked queue to the twin now serving
// the session, so recall, submit and snapshots all read one queue.
func (a *sessionActor) rehomeParked(to actorKey) {
	if len(a.parked) == 0 || to == a.key {
		return
	}
	a.handOffParked(a.mgr.actorForKey(to))
}

// handOffParked moves the whole parked queue onto target, or back to the
// manager when no target takes it, disarming the flush timer first.
func (a *sessionActor) handOffParked(target *sessionActor) {
	rows := a.parked
	a.parked = nil
	if a.parkTimer != nil {
		a.parkTimer.Stop()
		a.parkTimer = nil
	}
	a.refreshStatus()
	if target == nil {
		a.mgr.stashParks(a.key.sessionID, rows)
		return
	}
	a.mgr.offerParks(target, rows)
}

// abandonParks returns a stopping actor's parked queue to the manager, so a
// surviving twin or a re-adopted run picks the lines back up instead of
// losing them with the actor. A session exit cleared the queue already:
// nothing may flush past an exit.
func (a *sessionActor) abandonParks() {
	if len(a.parked) == 0 {
		return
	}
	next := a.mgr.route(a.key.sessionID)
	if next == a { // a stopping actor cannot take its own queue back
		next = nil
	}
	a.handOffParked(next)
}

// parkPreview returns the oldest parked prompt's display text, secrets
// withheld, empty when no parked line is a plain prompt.
func parkPreview(rows []parkedSubmit) string {
	if len(rows) == 0 {
		return ""
	}
	line := command.ParseLine(rows[0].params.Line)
	if line.Kind != command.KindPrompt {
		return ""
	}
	if session.HasSecretPrefix(recallSecretPrefix, line.Rest) {
		return "secret prompt"
	}
	return digestText(line.Rest)
}

// parkRows names every parked prompt for the snapshot payload, oldest first.
// Only plain prompts travel: shell and slash lines queued without a pendingId
// have no optimistic row to resolve, and secrets redact to empty text.
func parkRows(rows []parkedSubmit) []ctl.QueueRow {
	out := make([]ctl.QueueRow, 0, len(rows))
	for _, row := range rows {
		if row.params.PendingID == "" {
			continue
		}
		line := command.ParseLine(row.params.Line)
		if line.Kind != command.KindPrompt {
			continue
		}
		var text string
		if !session.HasSecretPrefix(recallSecretPrefix, line.Rest) {
			text = digestText(line.Rest)
		}
		out = append(out, ctl.QueueRow{ID: row.params.PendingID, Text: text})
	}
	return out
}

// serveState pairs the reconciled view with swarm's own facts, the shape
// init frames and snapshot polls both carry.
func (a *sessionActor) serveState() SessionState {
	st := SessionState{State: a.view.snapshot(), Oneshot: a.oneshot.Load()}
	if len(a.parked) > 0 {
		st.ParkedRows = parkRows(a.parked)
	}
	return st
}

// QueueSubmit parks one prompt line on the session until its model's provider
// has been quiet for the park window, then submits it as typed. Lines record
// into the workspace recall mirror once they land.
func (m *Manager) QueueSubmit(ctx context.Context, sessionID string, params ctl.SubmitParams) error {
	a := m.route(sessionID)
	if a == nil {
		return ErrUnknownSession
	}
	err, _ := mailboxCommand(ctx, a, func(reply chan error) actorMsg {
		return msgParkSubmit{params: params, reply: reply}
	})
	return err
}

// QueueRecall pops one parked prompt for edit-and-resubmit: the row the
// pending id names, or the newest when the id is empty. ok is false when
// nothing parked matches.
func (m *Manager) QueueRecall(ctx context.Context, sessionID, pendingID string) (ctl.SubmitParams, bool, error) {
	a := m.route(sessionID)
	if a == nil {
		return ctl.SubmitParams{}, false, ErrUnknownSession
	}
	res, err := mailboxCommand(ctx, a, func(reply chan cmdParkRecall) actorMsg {
		return msgParkRecall{pendingID: pendingID, reply: reply}
	})
	if err != nil {
		return ctl.SubmitParams{}, false, err
	}
	return res.params, res.ok, res.err
}

// loadParks mirrors the parked rows persisted before this manager started,
// grouped by session so a re-adopted session's actor can pick its queue back
// up. Best effort: unreadable rows log and stay lost.
func (m *Manager) loadParks(ctx context.Context) {
	rows, err := m.store.LoadParks(ctx)
	if err != nil {
		m.log.Warn("reading parked prompts failed", "err", err)
		return
	}
	for _, p := range rows {
		m.restoredParks[p.SessionID] = append(m.restoredParks[p.SessionID], parkedSubmit{
			id:       p.ID,
			params:   ctl.SubmitParams{Line: p.Line, PendingID: p.PendingID},
			queuedAt: p.QueuedAt,
		})
	}
}

// claimRestoredParks hands a preparing actor the session's stored parks when
// it is the twin commands route to, and otherwise moves them, together with
// any queue a twin already holds, onto that twin. Called on the actor
// goroutine at prepare, returning the rows this actor should append.
func (m *Manager) claimRestoredParks(a *sessionActor) []parkedSubmit {
	m.mu.Lock()
	rows := m.restoredParks[a.key.sessionID]
	delete(m.restoredParks, a.key.sessionID)
	winner := m.parkWinnerLocked(a)
	var movers []*sessionActor // twins asked to hand their queue to the winner
	if winner != nil {
		for key, twin := range m.actors {
			if key.sessionID == a.key.sessionID && twin != a && twin != winner {
				movers = append(movers, twin)
			}
		}
	}
	m.mu.Unlock()

	if winner == nil { // nothing tracks the session: the preparer keeps the rows
		return rows
	}
	if winner == a {
		for _, twin := range movers {
			m.askParkRehome(twin, a.key)
		}
		return rows
	}
	// another twin owns the seat: the whole queue follows it, so recall,
	// submit and snapshots all read the one actor commands reach
	m.offerParks(winner, rows)
	a.rehomeParked(winner.key)
	for _, twin := range movers {
		m.askParkRehome(twin, winner.key)
	}
	return nil
}

// parkWinnerLocked names the twin that should hold the session's park queue:
// actorForLocked's rule with the preparing actor counted online, since it is
// mid-prepare and publishes online moments later, so the queue always sits
// where commands route. mu must be held.
func (m *Manager) parkWinnerLocked(preparing *sessionActor) *sessionActor {
	return m.bestTwinLocked(preparing.key.sessionID, func(a *sessionActor) int {
		if a == preparing {
			return 0 // the online rank it is about to publish
		}
		return actorRank(a.status.Load().State)
	})
}

// offerParks mails rows onto one actor's queue, stashing them on the manager
// instead when the actor is gone or wedged, so a later prepare claims them.
// Rows must be non-empty: an empty message reads as the pull form.
func (m *Manager) offerParks(a *sessionActor, rows []parkedSubmit) {
	if len(rows) == 0 {
		return
	}
	m.mu.Lock()
	live := m.actors[a.key] == a
	m.mu.Unlock()
	if live {
		select {
		case a.mailbox <- msgRestoreParks{rows: rows}:
			return
		default:
		}
	}
	m.stashParks(a.key.sessionID, rows)
}

// askParkRehome mails one twin a request to move its park queue onto the
// winner. A wedged mailbox drops the request: the twin's own prepare or its
// stopping salvage reconciles the queue later.
func (m *Manager) askParkRehome(a *sessionActor, to actorKey) {
	select {
	case a.mailbox <- msgParkRehome{to: to}:
	default:
	}
}

// stashParks holds rows on the manager until some prepare claims them.
func (m *Manager) stashParks(sessionID string, rows []parkedSubmit) {
	if len(rows) == 0 {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.restoredParks[sessionID] = append(m.restoredParks[sessionID], rows...)
}

// takeRestoredParks drains one session's stored rows, the pull form behind an
// empty msgRestoreParks: a rebind's kick lands here once its actor processes it.
func (m *Manager) takeRestoredParks(sessionID string) []parkedSubmit {
	m.mu.Lock()
	defer m.mu.Unlock()
	rows := m.restoredParks[sessionID]
	delete(m.restoredParks, sessionID)
	return rows
}
