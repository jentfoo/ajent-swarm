package fleet

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/go-analyze/bulk"
)

// Attention kinds carried by the digest, one per live session row. The
// derivation below is the one transcription of the rules, clients render the
// kind, reason and wait verbatim instead of re-deriving them.
const (
	AttentionNeedsInput  = "needs-input"  // an open dialog wants an answer
	AttentionNeedsReview = "needs-review" // an idle session after an unacknowledged turn end
	AttentionAwaiting    = "awaiting"     // an idle agent waiting for its next prompt
	AttentionWorking     = "working"      // a turn is live or a spinner is up
)

// ErrNoAckStore reports an acknowledgment against a manager started without a
// store, which cannot settle attention for every device.
var ErrNoAckStore = errors.New("no attention ack store configured")

// AckStore persists attention acknowledgments, so one device's check-off
// settles the row for every device and survives restarts. Shared-inbox
// semantics: single-user service, no per-viewer scoping.
type AckStore interface {
	// AckDialog settles one dialog, keyed by session plus pid so twin
	// instances and restarted processes never settle each other's dialogs.
	AckDialog(ctx context.Context, sessionID string, pid int, dialogID uint64, at time.Time) error
	// AckTurn advances one session's acknowledged turn-end watermark, the
	// stored value only ever moves forward.
	AckTurn(ctx context.Context, sessionID string, turnEnd int64, at time.Time) error
	// DialogAcks returns every stored dialog acknowledgment.
	DialogAcks(ctx context.Context) ([]DialogAck, error)
	// TurnAcks returns every session's acknowledged turn-end watermark keyed
	// by session id.
	TurnAcks(ctx context.Context) (map[string]int64, error)
}

// DialogAck is one stored dialog acknowledgment row.
type DialogAck struct {
	SessionID string
	PID       int
	DialogID  uint64
	AckedAt   int64 // unix milliseconds
}

// dialogAckKey names one dialog acknowledgment: twin instances share a session
// id and are told apart by pid, matching the digest rows clients see.
type dialogAckKey struct {
	sessionID string
	pid       int
	dialogID  uint64
}

// maxDialogAcksPerSession mirrors the store's per-session dialog ack bound.
// Keep in step with pkg/store's maxDialogAcksPerSession.
const maxDialogAcksPerSession = 50

// loadAcks seeds the acknowledgment cache from the manager's store. Failures
// log once and leave the cache empty: every item reads unacknowledged until a
// write-through lands, so nothing settles silently wrong.
func (m *Manager) loadAcks(ctx context.Context) {
	m.ackWriteMu.Lock()
	defer m.ackWriteMu.Unlock()

	wctx, cancel := context.WithTimeout(ctx, storeWriteWait)
	defer cancel()
	dialogs, err := m.ackStore.DialogAcks(wctx)
	if err != nil {
		m.log.Warn("reading attention acks failed", "err", err)
		return
	}
	turns, err := m.ackStore.TurnAcks(wctx)
	if err != nil {
		m.log.Warn("reading attention acks failed", "err", err)
		return
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	acks := make(map[dialogAckKey]int64, len(dialogs))
	for _, d := range dialogs {
		acks[dialogAckKey{d.SessionID, d.PID, d.DialogID}] = d.AckedAt
	}
	m.dialogAcks = acks
	m.turnAcks = turns
}

// AckDialog settles one dialog's attention row everywhere: the store keeps the
// acknowledgment across restarts, and the cache feeds the next digest.
func (m *Manager) AckDialog(ctx context.Context, sessionID string, pid int, dialogID uint64) error {
	if strings.TrimSpace(sessionID) == "" {
		return ErrUnknownSession
	}
	if dialogID == 0 {
		return errors.New("dialog id must not be zero")
	}
	if m.ackStore == nil {
		return ErrNoAckStore
	}

	m.ackWriteMu.Lock()
	defer m.ackWriteMu.Unlock()

	wctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), storeWriteWait)
	defer cancel()
	now := time.Now()
	if err := m.ackStore.AckDialog(wctx, sessionID, pid, dialogID, now); err != nil {
		return err
	}
	m.mu.Lock()
	m.dialogAcks[dialogAckKey{sessionID, pid, dialogID}] = now.UnixMilli()
	m.pruneDialogAcksLocked(sessionID)
	m.mu.Unlock()
	return nil
}

// moveDialogAcksLocked rekeys a session's cached acknowledgments onto its
// recreated id, like the store's RebindSession, then prunes to the per-session
// bound. mu must be held.
func (m *Manager) moveDialogAcksLocked(oldID, newID string) {
	for _, key := range bulk.MapKeysSlice(m.dialogAcks) {
		if key.sessionID != oldID {
			continue
		}
		at := m.dialogAcks[key]
		delete(m.dialogAcks, key)
		key.sessionID = newID
		// a colliding row gives way, as the store's move does
		m.dialogAcks[key] = at
	}
	m.pruneDialogAcksLocked(newID)
}

// pruneDialogAcksLocked drops a session's oldest cached acknowledgments past
// the per-session bound, the store's retention rule: newest kept, ties by pid
// then dialog id. mu must be held.
func (m *Manager) pruneDialogAcksLocked(sessionID string) {
	keys := bulk.SliceFilter(func(k dialogAckKey) bool { return k.sessionID == sessionID },
		bulk.MapKeysSlice(m.dialogAcks))
	slices.SortFunc(keys, func(a, b dialogAckKey) int {
		return cmp.Or(
			cmp.Compare(m.dialogAcks[b], m.dialogAcks[a]),
			cmp.Compare(b.pid, a.pid),
			cmp.Compare(b.dialogID, a.dialogID),
		)
	})
	for _, k := range keys[min(len(keys), maxDialogAcksPerSession):] {
		delete(m.dialogAcks, k)
	}
}

// AckTurn settles the session's attention through turnEnd: acting later than
// an older turn end covers it too, so the watermark only ever moves forward.
func (m *Manager) AckTurn(ctx context.Context, sessionID string, turnEnd int64) error {
	if strings.TrimSpace(sessionID) == "" {
		return ErrUnknownSession
	}
	if turnEnd <= 0 {
		return errors.New("turn end must be positive")
	}
	if m.ackStore == nil {
		return ErrNoAckStore
	}

	m.ackWriteMu.Lock()
	defer m.ackWriteMu.Unlock()

	wctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), storeWriteWait)
	defer cancel()
	if err := m.ackStore.AckTurn(wctx, sessionID, turnEnd, time.Now()); err != nil {
		return err
	}
	m.mu.Lock()
	if turnEnd > m.turnAcks[sessionID] { // concurrent acks never move backward
		m.turnAcks[sessionID] = turnEnd
	}
	m.mu.Unlock()
	return nil
}

// ackFacts carries one digest row's folded acknowledgment state: how many of
// the row's open dialogs the ledger settled, the oldest one still waiting (the
// dialog the digest names and a check-off targets), and the session's
// acknowledged turn-end watermark.
type ackFacts struct {
	ackedOpen int
	dialogID  uint64 // oldest unsettled open dialog, 0 when none waits
	prompt    string // its one-line prompt
	at        int64  // when swarm first saw it, unix ms
	turn      int64  // the session's acknowledged turn-end watermark
}

// ackFactsFor reads every serving row's ack facts under one lock hold.
func (m *Manager) ackFactsFor(statuses []*Status) []ackFacts {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]ackFacts, len(statuses))
	for i, st := range statuses {
		out[i] = foldDialogAcks(st.SessionID, st.PID, st.dialogs, m.dialogAcks)
		out[i].turn = m.turnAcks[st.SessionID]
	}
	return out
}

// foldDialogAcks folds one row's open dialogs against the acknowledgment
// ledger: it counts the settled open dialogs and names the oldest unsettled
// one, so a checked-off dialog stops leading the row and the next one becomes
// the check-off's target.
func foldDialogAcks(
	sessionID string, pid int, dialogs []openDialog, acked map[dialogAckKey]int64,
) ackFacts {
	var f ackFacts
	for _, dlg := range dialogs {
		if _, ok := acked[dialogAckKey{sessionID, pid, dlg.id}]; ok {
			f.ackedOpen++
			continue
		}
		if f.dialogID == 0 { // dialogs run oldest first, ids never zero
			f.dialogID, f.prompt, f.at = dlg.id, dlg.prompt, dlg.at
		}
	}
	return f
}

// deriveAttention folds one serving row and its ack facts into a digest row.
// Needs input beats a parked prompt, a parked session works while it waits out
// its quiet window, then an idle agent awaits its next prompt, and only busy
// sessions work (a turn live, a spinner up, or a tool call awaiting its
// result). A needs-input row names the oldest open dialog the ledger has not
// settled, so a check-off always targets a dialog still waiting, and the next
// dialog becomes addressable once one is checked off. A one-shot works until
// its run ends, it never awaits a prompt.
func deriveAttention(st *Status, acks ackFacts) Attention {
	row := Attention{
		digestFacts: st.digestFacts,
		AckedTurn:   acks.turn,
	}

	if unacked := st.OpenInteractions - acks.ackedOpen; unacked > 0 {
		row.Kind = AttentionNeedsInput
		row.DialogID = acks.dialogID
		row.DialogPrompt = acks.prompt
		row.DialogAt = acks.at
		row.Since = acks.at
		if prompt := strings.TrimSpace(acks.prompt); prompt != "" {
			row.Reason = prompt
		} else {
			row.Reason = strconv.Itoa(unacked) + " more dialog(s) open"
		}
		return row
	}

	if st.Oneshot {
		row.Kind = AttentionWorking
		row.Reason = oneshotActivity(st.Activity)
		return row
	}

	busy := st.Running || st.Spinning || st.OpenToolCalls > 0
	if st.Parked > 0 {
		row.Kind = AttentionWorking
		row.Since = st.ParkedAt
		switch {
		case busy && strings.TrimSpace(st.Activity) != "":
			row.Reason = st.Activity
		case st.Parked > 1:
			row.Reason = strconv.Itoa(st.Parked) + " prompts queued for idle"
		case st.ParkedPrompt != "":
			row.Reason = "queued: " + st.ParkedPrompt
		default:
			row.Reason = "prompt queued for idle"
		}
		return row
	}

	if !busy && st.LastTurnEnd > 0 && st.LastTurnEnd > acks.turn {
		row.Kind = AttentionNeedsReview
		row.Reason = stopReasonText(st.LastStop, st.LastStopErr)
		row.Since = st.LastTurnEnd
		return row
	}

	if !busy {
		row.Kind = AttentionAwaiting
		if reason := strings.TrimSpace(st.Activity); reason != "" {
			row.Reason = reason
		} else {
			row.Reason = "waiting for a prompt"
		}
		return row
	}

	row.Kind = AttentionWorking
	row.Reason = st.Activity
	return row
}

// oneshotActivity is a one-shot's digest reason: its top activity, else the run.
func oneshotActivity(activity string) string {
	if text := strings.TrimSpace(activity); text != "" {
		return text
	}
	return "one-shot run"
}

// stopReasonText renders one turn end as the digest's one-line reason. Mirrors
// describeStop in web/src/workspace/attention.ts, keep them in step.
func stopReasonText(stop, stopErr string) string {
	if stopErr != "" {
		return "turn failed"
	}
	switch stop {
	case "end_turn":
		return "turn complete"
	case "max_tokens":
		return "stopped: max tokens"
	case "aborted":
		return "turn interrupted"
	case "tool_use", "incomplete":
		return "turn paused unfinished"
	case "error":
		return "turn failed"
	case "", "unknown":
		return "turn finished"
	default:
		return "stopped: " + stop
	}
}
