package fleet

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/go-analyze/bulk"
)

// Group bounds. maxGroups caps the registry, maxGroupNameRunes bounds one
// display name, paletteSize is the number of assignable colors, and
// groupAdoptGrace is how long a member without a listing row stays unknown
// after start.
const (
	maxGroups         = 32
	maxGroupNameRunes = 60
	paletteSize       = 8
	groupAdoptGrace   = 30 * time.Second
)

// Group refusals, the API layer maps each onto its coded response.
var (
	ErrGroupInvalid  = errors.New("invalid group")
	ErrGroupNotFound = errors.New("unknown group")
	ErrTooManyGroups = errors.New("too many groups")
)

// GroupStore persists the group registry, so groups survive service restarts.
// nil keeps groups ephemeral.
type GroupStore interface {
	SaveGroup(ctx context.Context, g Group) error
	AssignSessions(ctx context.Context, groupID string, sessionIDs []string) error
	DeleteGroup(ctx context.Context, id string) error
	LoadGroups(ctx context.Context) ([]Group, error)
}

// Group is one colored, optionally named bundle of sessions, the wire record
// verbatim. Membership partitions the live session set: at most one group per
// session, so every row carries exactly one color.
type Group struct {
	ID        string   `json:"id"`
	Name      string   `json:"name,omitempty"`
	Color     int      `json:"color"`     // 1..paletteSize
	Members   []string `json:"members"`   // session ids, oldest first
	CreatedAt int64    `json:"createdAt"` // unix milliseconds
	UpdatedAt int64    `json:"updatedAt"` // unix milliseconds
}

// GroupPatch renames or recolors one group: at least one field, an empty
// name clears it, color is a palette index.
type GroupPatch struct {
	Name  *string
	Color *int
}

// groupRun is one registered group beside its member set for O(1)
// membership. Manager.mu guards the whole struct.
type groupRun struct {
	g       Group
	members map[string]struct{}
}

// snapshot returns the record with a copied member list, safe to hand out
// past the lock.
func (r *groupRun) snapshot() Group {
	g := r.g
	g.Members = slices.Clone(g.Members)
	if g.Members == nil {
		g.Members = []string{} // an empty group still serializes members as []
	}
	return g
}

// loadGroups reads every stored group into the registry. A failed read logs
// and leaves the registry to the chain backfill.
func (m *Manager) loadGroups(ctx context.Context) {
	wctx, cancel := context.WithTimeout(ctx, storeWriteWait)
	defer cancel()
	rows, err := m.groupStore.LoadGroups(wctx)
	if err != nil {
		m.log.Warn("reading groups failed", "err", err)
		return
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	for _, g := range rows {
		m.addGroupLocked(g)
	}
}

// addGroupLocked registers one group and its membership edges. mu must be
// held.
func (m *Manager) addGroupLocked(g Group) *groupRun {
	run := &groupRun{g: g, members: bulk.SliceToSet(g.Members)}
	m.groups[g.ID] = run
	for _, id := range g.Members {
		m.groupOf[id] = g.ID
	}
	return run
}

// unregisterGroupLocked drops one group and every membership edge pointing
// at it. mu must be held.
func (m *Manager) unregisterGroupLocked(id string) {
	if run, ok := m.groups[id]; ok {
		for member := range run.members {
			if m.groupOf[member] == id {
				delete(m.groupOf, member)
			}
		}
	}
	delete(m.groups, id)
}

// persistGroupLocked writes one group row to the store, best effort. mu must
// be held.
func (m *Manager) persistGroupLocked(g Group) {
	if m.groupStore == nil {
		return
	}
	if err := m.groupStore.SaveGroup(m.storeCtx, g); err != nil {
		m.log.Warn("group not persisted", "group", g.ID, "err", err)
	}
}

// persistMembersLocked writes one membership move to the store, best effort.
// An empty group id clears membership. mu must be held.
func (m *Manager) persistMembersLocked(groupID string, sessionIDs []string) {
	if m.groupStore == nil {
		return
	}
	if err := m.groupStore.AssignSessions(m.storeCtx, groupID, sessionIDs); err != nil {
		m.log.Warn("group membership not persisted", "group", groupID, "err", err)
	}
}

// dropGroupLocked deletes one group's row from the store, best effort. mu
// must be held.
func (m *Manager) dropGroupLocked(id string) {
	if m.groupStore == nil {
		return
	}
	if err := m.groupStore.DeleteGroup(m.storeCtx, id); err != nil {
		m.log.Warn("group not deleted", "group", id, "err", err)
	}
}

// leastUsedColorLocked picks the palette color carrying the fewest members,
// ties broken by lowest index. mu must be held.
func (m *Manager) leastUsedColorLocked() int {
	counts := make([]int, paletteSize+1)
	for _, run := range m.groups {
		if run.g.Color >= 1 && run.g.Color <= paletteSize {
			counts[run.g.Color] += len(run.members)
		}
	}
	best := 1
	for c := 2; c <= paletteSize; c++ {
		if counts[c] < counts[best] {
			best = c
		}
	}
	return best
}

// newGroupLocked creates one unnamed group with the least-used color over
// members, persisting both rows. A member already grouped leaves its group.
// mu must be held.
func (m *Manager) newGroupLocked(members []string) *groupRun {
	for _, id := range members {
		m.dropMemberLocked(id)
	}

	var seed [4]byte
	rand.Read(seed[:]) // crypto/rand never fails, nothing sensible to answer anyway
	now := time.Now().UnixMilli()
	run := m.addGroupLocked(Group{
		ID:        "grp_" + hex.EncodeToString(seed[:]),
		Color:     m.leastUsedColorLocked(),
		Members:   slices.Clone(members),
		CreatedAt: now,
		UpdatedAt: now,
	})
	m.persistGroupLocked(run.g)
	m.persistMembersLocked(run.g.ID, run.g.Members)
	return run
}

// dropMemberLocked removes one session from its group in the registry and
// persists that group's row, the caller persists the membership. mu must be
// held.
func (m *Manager) dropMemberLocked(sessionID string) {
	run := m.groups[m.groupOf[sessionID]]
	if run == nil {
		return
	}
	delete(run.members, sessionID)
	delete(m.groupOf, sessionID)
	run.g.Members = slices.DeleteFunc(run.g.Members, func(id string) bool { return id == sessionID })
	run.g.UpdatedAt = time.Now().UnixMilli()
	m.persistGroupLocked(run.g)
}

// joinGroupLocked moves the sessions into one registered group, each leaving
// its former group behind. Sessions already inside stay put. mu must be
// held.
func (m *Manager) joinGroupLocked(groupID string, sessionIDs []string) *groupRun {
	run := m.groups[groupID]
	// an owned copy: the filter may answer a view of sessionIDs, and the
	// moves below mutate source rows that can share its backing array
	added := slices.Clone(bulk.SliceFilter(
		func(id string) bool { _, ok := run.members[id]; return !ok }, sessionIDs))
	if len(added) == 0 {
		return run
	}
	for _, id := range added {
		m.dropMemberLocked(id)
		run.members[id] = struct{}{}
		m.groupOf[id] = groupID
	}
	slices.Sort(added) // the batch lands in id order, like the store reads it back
	run.g.Members = append(run.g.Members, added...)
	run.g.UpdatedAt = time.Now().UnixMilli()
	m.persistGroupLocked(run.g)
	m.persistMembersLocked(groupID, added)
	return run
}

// mergeGroupsLocked moves every member of the source group into the target's
// and deletes the source. The target's name and color win, an unnamed target
// adopts the source's. mu must be held.
func (m *Manager) mergeGroupsLocked(targetID, sourceID string) *groupRun {
	target := m.groups[targetID]
	source := m.groups[sourceID]
	if target.g.Name == "" {
		target.g.Name = source.g.Name
		target.g.Color = source.g.Color
	}
	run := m.joinGroupLocked(targetID, source.g.Members)
	m.unregisterGroupLocked(sourceID)
	m.dropGroupLocked(sourceID) // a crash before this leaves an empty source row the sweep removes
	return run
}

// GroupWith groups the anchor session with the other one. Neither grouped
// creates a group, one grouped has the ungrouped one join, and both grouped
// merges the other's whole group into the anchor's. The same pair already in
// one group answers without a write. At least one session must be live: a
// pair of ended rows could only form a group the prune dissolves at once.
func (m *Manager) GroupWith(_ context.Context, anchor, other string) (Group, error) {
	if strings.TrimSpace(anchor) == "" || strings.TrimSpace(other) == "" {
		return Group{}, ErrGroupInvalid
	}
	if anchor == other {
		return Group{}, fmt.Errorf("%w: a session cannot group with itself", ErrGroupInvalid)
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	// a session without a listing row cannot be grouped or merged
	listed, live := m.listingLocked()
	if !listed[anchor] || !listed[other] {
		return Group{}, ErrUnknownSession
	}
	if !live[anchor] && !live[other] {
		return Group{}, fmt.Errorf("%w: both sessions have ended", ErrGroupInvalid)
	}
	// dead groups reclaim before the cap counts them, and a dead anchor
	// group reads ungrouped, the way the listing already shows it
	m.pruneGroupsWithLocked(listed, live)

	anchorGroup, otherGroup := m.groupOf[anchor], m.groupOf[other]
	var run *groupRun
	switch {
	case anchorGroup != "" && anchorGroup == otherGroup:
		run = m.groups[anchorGroup] // already one group: no write
	case anchorGroup != "" && otherGroup != "":
		run = m.mergeGroupsLocked(anchorGroup, otherGroup)
	case anchorGroup != "":
		run = m.joinGroupLocked(anchorGroup, []string{other})
	case otherGroup != "":
		run = m.joinGroupLocked(otherGroup, []string{anchor})
	default:
		if len(m.groups) >= maxGroups {
			return Group{}, ErrTooManyGroups
		}
		members := []string{anchor, other}
		slices.Sort(members) // id order, the same one the store reads back
		run = m.newGroupLocked(members)
	}
	// every mutation prunes: a merge that empties the source, or a join that
	// leaves the former group behind, reclaims it at once
	m.pruneGroupsWithLocked(listed, live)
	return run.snapshot(), nil
}

// UpdateGroup applies one patch under a single lock hold: the color's range
// refuses first, so a refused patch leaves the name alone too. Overlong names
// clip instead of poisoning rows.
func (m *Manager) UpdateGroup(_ context.Context, id string, p GroupPatch) (Group, error) {
	if p.Name == nil && p.Color == nil {
		return Group{}, ErrGroupInvalid
	}
	if p.Color != nil && (*p.Color < 1 || *p.Color > paletteSize) {
		return Group{}, ErrGroupInvalid
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	run, ok := m.groups[id]
	if !ok {
		return Group{}, ErrGroupNotFound
	}
	if p.Name != nil {
		run.g.Name = clipRunes(strings.TrimSpace(*p.Name), maxGroupNameRunes)
	}
	if p.Color != nil {
		run.g.Color = *p.Color
	}
	run.g.UpdatedAt = time.Now().UnixMilli()
	m.persistGroupLocked(run.g)
	return run.snapshot(), nil
}

// RemoveFromGroup clears one session's membership, a no-op when the session
// is ungrouped.
func (m *Manager) RemoveFromGroup(_ context.Context, sessionID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.groupOf[sessionID] == "" {
		return nil
	}
	m.dropMemberLocked(sessionID)
	m.persistMembersLocked("", []string{sessionID})
	m.pruneGroupsLocked() // a remove that empties the group reclaims it
	return nil
}

// DissolveGroup deletes one group and every membership row.
func (m *Manager) DissolveGroup(_ context.Context, id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	if _, ok := m.groups[id]; !ok {
		return ErrGroupNotFound
	}
	m.unregisterGroupLocked(id)
	m.dropGroupLocked(id)
	return nil
}

// Group reads one record by id, false for an unknown group.
func (m *Manager) Group(id string) (Group, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	run, ok := m.groups[id]
	if !ok {
		return Group{}, false
	}
	return run.snapshot(), true
}

// groupFold carries one session's group facts onto a listing or digest row.
type groupFold struct {
	groupID string
	name    string
	color   int
}

// groupFolds returns one fold per member of every group with a live member,
// keyed by session id. Before adoption settles every group folds, so startup
// never flashes a group away mid-discovery.
func (m *Manager) groupFolds() map[string]groupFold {
	m.mu.Lock()
	defer m.mu.Unlock()
	_, live := m.listingLocked()
	settled := m.groupsAdopted.Load()

	var out map[string]groupFold
	for _, run := range m.groups {
		if settled && !slices.ContainsFunc(run.g.Members, func(id string) bool { return live[id] }) {
			continue
		}
		for _, id := range run.g.Members {
			if out == nil {
				out = make(map[string]groupFold, len(run.g.Members))
			}
			out[id] = groupFold{groupID: run.g.ID, name: run.g.Name, color: run.g.Color}
		}
	}
	return out
}

// foldGroupFacts applies one fold onto a row, additive beside the row's own
// kind and reason.
func foldGroupFacts(f *digestFacts, fold groupFold) {
	f.GroupID = fold.groupID
	f.GroupName = fold.name
	f.GroupColor = fold.color
}

// listingLocked returns the set of sessions with a listing row and the subset
// whose row reads live, from the same sources Sessions() serves. mu must be
// held.
func (m *Manager) listingLocked() (listed, live map[string]bool) {
	listed, live = make(map[string]bool), make(map[string]bool)
	for _, a := range m.actors {
		id := a.key.sessionID
		listed[id] = true
		if st := a.status.Load(); st != nil &&
			(st.State == ChildOnline || st.State == ChildReconnecting) {
			live[id] = true
		}
	}
	// records speak only for sessions no actor serves, the listing gives an
	// actor's row precedence; a running record lists as reconnecting
	note := func(rec ChildRecord) {
		id := rec.SessionID
		if id != "" && !listed[id] {
			listed[id] = true
			live[id] = rec.ExitedAt.IsZero()
		}
	}
	for _, cp := range m.children {
		note(cp.rec)
	}
	for _, rec := range m.externals {
		note(rec)
	}
	return listed, live
}

// pruneGroupsLocked deletes every group with no live member. A member with
// no listing row counts as unknown until adoption settles, then dead. mu must
// be held.
func (m *Manager) pruneGroupsLocked() {
	listed, live := m.listingLocked()
	m.pruneGroupsWithLocked(listed, live)
}

// pruneGroupsWithLocked is pruneGroupsLocked over a listing snapshot the
// caller read under the same lock hold. mu must be held.
func (m *Manager) pruneGroupsWithLocked(listed, live map[string]bool) {
	if len(m.groups) == 0 {
		return
	}
	settled := m.groupsAdopted.Load()
	for id, run := range m.groups {
		alive := slices.ContainsFunc(run.g.Members, func(member string) bool {
			return live[member] || (!settled && !listed[member])
		})
		if !alive {
			m.unregisterGroupLocked(id)
			m.dropGroupLocked(id)
		}
	}
}

// inheritChainGroup moves the child and its chain descendants into the
// parent's group, or opens a group over both when the parent is ungrouped.
// A store failure only logs, the chain never fails on it. Runs at chain
// creation only: a restart never re-applies it, so a group the user
// dissolved stays dissolved.
func (m *Manager) inheritChainGroup(parent, child string) {
	m.mu.Lock()
	defer m.mu.Unlock()

	target := m.groupOf[parent]
	// the child first, then every session reachable from it through the chain
	// registry
	following := append([]string{child}, m.chainDescendantsLocked(child)...)
	switch target {
	case "":
		if len(m.groups) >= maxGroups {
			m.log.Warn("chain group not created", "parent", parent, "child", child,
				"reason", ErrTooManyGroups.Error())
			return
		}
		members := slices.Sorted(maps.Keys(bulk.SliceToSet(append([]string{parent}, following...))))
		g := m.newGroupLocked(members)
		m.log.Info("chain opened a session group", "group", g.g.ID, "parent", parent, "child", child)
	default:
		m.joinGroupLocked(target, following) // ones already inside stay put
	}
	m.pruneGroupsLocked() // a move that empties the child's former group reclaims it
}

// chainDescendantsLocked returns every session reachable from start through
// chain links naming it as the parent, transitively. mu must be held.
func (m *Manager) chainDescendantsLocked(start string) []string {
	var out []string
	seen := map[string]struct{}{start: {}}
	frontier := []string{start}
	for len(frontier) > 0 {
		cur := frontier[0]
		frontier = frontier[1:]
		for _, run := range m.chains {
			if run.ch.ParentID != cur {
				continue
			}
			child := run.ch.ChildID
			if _, ok := seen[child]; ok {
				continue
			}
			seen[child] = struct{}{}
			out = append(out, child)
			frontier = append(frontier, child)
		}
	}
	return out
}
