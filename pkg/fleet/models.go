package fleet

import (
	"cmp"
	"context"
	"slices"
	"strings"
	"time"

	"github.com/go-analyze/bulk"
	"github.com/jentfoo/ajent/pkg/ctl"
)

// modelRowWait bounds one instance's snapshot read in the listing: the state
// is memory behind a mailbox, so anything slower means the actor is busy with
// an upstream call and the row just drops out of this best-effort list.
const modelRowWait = 500 * time.Millisecond

// ModelRow is one live instance's model facts. Current always comes from that
// instance's snapshot, switching happens through ModelSet against the same
// registry models.get lists, with no picker dialog to ride. Twin instances
// sharing a session id list one row each, told apart by pid.
type ModelRow struct {
	SessionID string         `json:"sessionId"`
	PID       int            `json:"pid,omitempty"`
	Current   ctl.ModelState `json:"current"`
}

// ModelRows lists one row per live instance with the model its own snapshot
// holds: every twin contributes its own row, one twin never stands in for
// another. Rows order by session id, then pid.
func (m *Manager) ModelRows(ctx context.Context) []ModelRow {
	actors := m.servingActors()

	out := make([]ModelRow, 0, len(actors))
	for _, a := range actors {
		st := a.status.Load()
		rctx, cancel := context.WithTimeout(ctx, modelRowWait)
		state, err := m.actorSnapshot(rctx, a)
		cancel()
		if err != nil { // an actor mid-teardown just drops out
			continue
		}
		out = append(out, ModelRow{SessionID: a.key.sessionID, PID: st.PID, Current: state.Model})
	}
	slices.SortFunc(out, func(a, b ModelRow) int {
		return cmp.Or(strings.Compare(a.SessionID, b.SessionID), cmp.Compare(a.PID, b.PID))
	})
	return out
}

// ModelOptions unions every live instance's model registry into one sorted
// key list: the choices a swarm-level picker (the titling model) offers.
// Every twin contributes its own registry, so a model only one of them
// resolves still lists. An instance that will not answer just drops out of
// the union.
func (m *Manager) ModelOptions(ctx context.Context) []ctl.ModelState {
	byKey := make(map[string]ctl.ModelState)
	for _, a := range m.servingActors() {
		rctx, cancel := context.WithTimeout(ctx, modelRowWait)
		listing, err := m.actorModels(rctx, a)
		cancel()
		if err != nil { // an actor mid-teardown just drops out
			continue
		}
		for _, row := range listing.Models {
			byKey[row.Key] = row
		}
	}
	out := bulk.MapValuesSlice(byKey)
	slices.SortFunc(out, func(a, b ctl.ModelState) int { return strings.Compare(a.Key, b.Key) })
	return out
}
