package fleet

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"slices"
	"sync"
	"time"

	"github.com/go-analyze/bulk"
	"github.com/stretchr/testify/assert"
)

// memStore is the one in-memory Store behind manager-level tests, every
// feature seam on one value so Options' single Store field carries them all.
// Feature tests assert through its helpers; failure-injection doubles embed
// it and override one method.
type memStore struct {
	mu sync.Mutex

	childNext        int64
	childRows        map[int64]ChildRecord
	childOldestFirst bool // serve child rows oldest first

	titles map[string]string

	settings map[string]string
	bounded  map[string]bool // key -> its newest write carried a deadline

	recallRows map[int64]recallRow
	recallNext int64
	scrubs     []int64

	ackDialogs map[dialogAckKey]int64 // acked at, unix milliseconds
	ackTurns   map[string]int64

	chainRows map[string]Chain

	parkRows []ParkedPrompt
	parkNext int64

	groups    map[string]Group
	members   map[string]string // session id -> group id
	addedAt   map[string]int64  // session id -> assignment stamp, orders members
	groupNext int64

	recovery      RecoveryRecord
	recoverySaved bool
	rebinds       [][2]string
}

var _ Store = (*memStore)(nil)

func newMemStore() *memStore {
	return &memStore{
		childRows:  make(map[int64]ChildRecord),
		titles:     make(map[string]string),
		settings:   make(map[string]string),
		bounded:    make(map[string]bool),
		recallRows: make(map[int64]recallRow),
		ackDialogs: make(map[dialogAckKey]int64),
		ackTurns:   make(map[string]int64),
		chainRows:  make(map[string]Chain),
		groups:     make(map[string]Group),
		members:    make(map[string]string),
		addedAt:    make(map[string]int64),
		recallNext: 100,
		parkNext:   1,
	}
}

// recallRow is one stored recall mirror row.
type recallRow struct {
	workspace string
	text      string
	at        time.Time
}

func (s *memStore) CreateChild(_ context.Context, rec ChildRecord) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.childNext++
	rec.ID = s.childNext
	if rec.Origin == "" {
		rec.Origin = SpawnedBySwarm
	}
	s.childRows[s.childNext] = rec
	return s.childNext, nil
}

// CreateChildIfAbsent inserts unless the pid already names the same session,
// mirroring the SQLite store's dedupe: repeated discovery passes over the
// same process never duplicate a row, a reused pid records beside the old
// row's history.
func (s *memStore) CreateChildIfAbsent(_ context.Context, rec ChildRecord) (int64, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, row := range s.childRows {
		if row.PID == rec.PID && row.SessionID == rec.SessionID {
			return row.ID, false, nil
		}
	}
	s.childNext++
	rec.ID = s.childNext
	if rec.Origin == "" {
		rec.Origin = SpawnedBySwarm
	}
	s.childRows[s.childNext] = rec
	return s.childNext, true, nil
}

func (s *memStore) UpdateChild(_ context.Context, rec ChildRecord) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.childRows[rec.ID]; !ok {
		return fmt.Errorf("no child row %d", rec.ID)
	}
	s.childRows[rec.ID] = rec
	return nil
}

// DeleteChild removes one row, mirroring the SQLite store: an unknown id is
// already gone.
func (s *memStore) DeleteChild(_ context.Context, id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.childRows, id)
	return nil
}

func (s *memStore) Children(_ context.Context) ([]ChildRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := bulk.MapValuesSlice(s.childRows)
	// the SQLite store reads newest first, adopt must stay order-agnostic
	slices.SortFunc(out, func(a, b ChildRecord) int { return cmp.Compare(b.ID, a.ID) })
	if s.childOldestFirst {
		slices.Reverse(out)
	}
	return out, nil
}

// byPID returns the newest row recorded for the pid: a reused pid keeps one
// row per process generation, and the newest is the one the manager retains.
func (s *memStore) byPID(pid int) (ChildRecord, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	matches := bulk.SliceFilter(func(rec ChildRecord) bool { return rec.PID == pid },
		bulk.MapValuesSlice(s.childRows))
	if len(matches) == 0 {
		return ChildRecord{}, false
	}
	return slices.MaxFunc(matches, func(a, b ChildRecord) int { return cmp.Compare(a.ID, b.ID) }), true
}

func (s *memStore) SetSessionTitle(_ context.Context, sessionID, title string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	// an empty title records a clear, mirroring the store's unset marker
	s.titles[sessionID] = title
	return nil
}

func (s *memStore) SessionTitles(context.Context) (map[string]string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return maps.Clone(s.titles), nil
}

func (s *memStore) SessionTitle(_ context.Context, sessionID string) (string, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	title, ok := s.titles[sessionID]
	return title, ok, nil
}

// titlesSnapshot reads the stored titles for assertions.
func (s *memStore) titlesSnapshot() map[string]string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return maps.Clone(s.titles)
}

func (s *memStore) Setting(_ context.Context, key string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.settings[key], nil
}

func (s *memStore) SetSetting(ctx context.Context, key, value string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, s.bounded[key] = ctx.Deadline()
	if value == "" {
		delete(s.settings, key)
		return nil
	}
	s.settings[key] = value
	return nil
}

// settingsSnapshot reads the stored settings for assertions.
func (s *memStore) settingsSnapshot() map[string]string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return maps.Clone(s.settings)
}

// wroteBounded reports whether the key's newest write arrived with a deadline.
func (s *memStore) wroteBounded(key string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.bounded[key]
}

func (s *memStore) RecordRecallLine(_ context.Context, workspace, text string, at time.Time) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.recallNext++
	s.recallRows[s.recallNext] = recallRow{workspace: workspace, text: text, at: at}
	return s.recallNext, nil
}

func (s *memStore) ScrubRecallLine(_ context.Context, id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	row, ok := s.recallRows[id]
	if !ok {
		return assert.AnError
	}
	s.scrubs = append(s.scrubs, id)
	row.text = ""
	s.recallRows[id] = row
	return nil
}

func (s *memStore) RecallLines(_ context.Context, workspace, _ string, _ int) ([]RecallLine, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []RecallLine
	for id, row := range s.recallRows {
		if row.workspace != workspace || row.text == "" {
			continue
		}
		out = append(out, RecallLine{ID: id, Text: row.text, CreatedAt: row.at})
	}
	return out, nil
}

// texts lists every mirror row as workspace|text for assertions.
func (s *memStore) texts() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]string, 0, len(s.recallRows))
	for _, row := range s.recallRows {
		out = append(out, row.workspace+"|"+row.text)
	}
	return out
}

// scrubbed lists the ids a scrub withheld, in order.
func (s *memStore) scrubbed() []int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]int64(nil), s.scrubs...)
}

func (s *memStore) AckDialog(_ context.Context,
	sessionID string, pid int, dialogID uint64, at time.Time,
) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ackDialogs[dialogAckKey{sessionID, pid, dialogID}] = at.UnixMilli()
	return nil
}

func (s *memStore) AckTurn(_ context.Context,
	sessionID string, turnEnd int64, _ time.Time,
) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if turnEnd > s.ackTurns[sessionID] {
		s.ackTurns[sessionID] = turnEnd
	}
	return nil
}

func (s *memStore) DialogAcks(context.Context) ([]DialogAck, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]DialogAck, 0, len(s.ackDialogs))
	for k, at := range s.ackDialogs {
		out = append(out, DialogAck{
			SessionID: k.sessionID, PID: k.pid,
			DialogID: k.dialogID, AckedAt: at,
		})
	}
	return out, nil
}

func (s *memStore) TurnAcks(context.Context) (map[string]int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return maps.Clone(s.ackTurns), nil
}

func (s *memStore) SaveChain(_ context.Context, ch Chain) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.chainRows[ch.ID] = ch
	return nil
}

func (s *memStore) DeleteChain(_ context.Context, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.chainRows, id)
	return nil
}

func (s *memStore) LoadChains(_ context.Context) ([]Chain, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Chain, 0, len(s.chainRows))
	for _, ch := range s.chainRows {
		out = append(out, ch)
	}
	slices.SortFunc(out, func(a, b Chain) int { return int(a.CreatedAt - b.CreatedAt) })
	return out, nil
}

// chainRow reads one stored chain, missing ids answer a zero Chain.
func (s *memStore) chainRow(id string) Chain {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.chainRows[id]
}

// putChainRow forces one stored record, tests use it to replay a crash that
// dropped the last persist.
func (s *memStore) putChainRow(ch Chain) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.chainRows[ch.ID] = ch
}

func (s *memStore) SavePark(_ context.Context, p ParkedPrompt) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p.ID = s.parkNext
	s.parkNext++
	s.parkRows = append(s.parkRows, p)
	return p.ID, nil
}

func (s *memStore) DeletePark(_ context.Context, id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.parkRows = bulk.SliceFilterInPlace(func(p ParkedPrompt) bool { return p.ID != id }, s.parkRows)
	return nil
}

func (s *memStore) ClearParks(_ context.Context, sessionID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.parkRows = bulk.SliceFilterInPlace(func(p ParkedPrompt) bool { return p.SessionID != sessionID }, s.parkRows)
	return nil
}

func (s *memStore) LoadParks(_ context.Context) ([]ParkedPrompt, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.parkRows), nil
}

// allParks snapshots the stored parks for assertions.
func (s *memStore) allParks() []ParkedPrompt {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.parkRows)
}

func (s *memStore) SaveGroup(_ context.Context, g Group) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	row := g
	row.Members = nil // members are written separately, like the SQLite store
	s.groups[g.ID] = row
	return nil
}

func (s *memStore) AssignSessions(_ context.Context, groupID string, sessionIDs []string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, id := range sessionIDs {
		if groupID == "" {
			delete(s.members, id)
			continue
		}
		s.members[id] = groupID
		s.groupNext++
		s.addedAt[id] = s.groupNext
	}
	return nil
}

func (s *memStore) DeleteGroup(_ context.Context, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.groups, id)
	for sessionID, groupID := range s.members {
		if groupID == id {
			delete(s.members, sessionID)
		}
	}
	return nil
}

func (s *memStore) LoadGroups(_ context.Context) ([]Group, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	out := make([]Group, 0, len(s.groups))
	for id := range s.groups {
		out = append(out, s.groupRowLocked(id))
	}
	slices.SortFunc(out, func(a, b Group) int { return int(a.CreatedAt - b.CreatedAt) })
	return out, nil
}

// groupRowLocked reads one stored record beside its membership for assertions.
// An unknown id answers a zero record. mu must be held.
func (s *memStore) groupRowLocked(id string) Group {
	row := s.groups[id]
	row.Members = []string{}
	for sessionID, groupID := range s.members {
		if groupID == id {
			row.Members = append(row.Members, sessionID)
		}
	}
	slices.SortFunc(row.Members, func(a, b string) int {
		return int(s.addedAt[a] - s.addedAt[b])
	})
	return row
}

// groupRow reads one stored record beside its membership.
func (s *memStore) groupRow(id string) Group {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.groupRowLocked(id)
}

func (s *memStore) LoadRecovery(_ context.Context) (RecoveryRecord, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.recovery, s.recoverySaved, nil
}

func (s *memStore) SaveRecovery(_ context.Context, rec RecoveryRecord) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.recovery, s.recoverySaved = rec, true
	return nil
}

func (s *memStore) RebindSession(_ context.Context, oldID, newID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.rebinds = append(s.rebinds, [2]string{oldID, newID})
	return nil
}

// recoveryRecord reads the stored record for assertions.
func (s *memStore) recoveryRecord() RecoveryRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.recovery
}
