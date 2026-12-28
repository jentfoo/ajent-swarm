package fleet

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	fleettest "github.com/jentfoo/ajent-swarm/pkg/fleet/fleettest"
	"github.com/jentfoo/ajent/pkg/ctl"
)

func TestModelRows(t *testing.T) {
	t.Parallel()

	t.Run("twins_read_their_own_snapshots", func(t *testing.T) {
		t.Parallel()
		m, home := newTestFleet(t, nil)
		const id = "01MODELROWS000000000"
		older, newer := twinStubs(t, home, id, "model-rows-a.jsonl", "model-rows-b.jsonl")
		older.SetSnapshot(ctl.State{Model: ctl.ModelState{Key: "z/small", Short: "Zed Small"}})
		newer.SetSnapshot(ctl.State{Model: ctl.ModelState{Key: "a/big", Short: "Aye Big"}})
		publishTwins(t, m, older, newer)

		rows := m.ModelRows(t.Context())
		require.Len(t, rows, 2)
		// the session id repeats, the pid keeps the rows apart, and each row
		// carries its own twin's model rather than one selected twin's
		assert.Equal(t, id, rows[0].SessionID)
		assert.Equal(t, id, rows[1].SessionID)
		assert.Less(t, rows[0].PID, rows[1].PID)
		assert.Equal(t, "z/small", rows[0].Current.Key)
		assert.Equal(t, "a/big", rows[1].Current.Key)
	})

	t.Run("failed_reads_drop_their_rows", func(t *testing.T) {
		t.Parallel()
		m, home := newTestFleet(t, nil)
		f := fleettest.New(t, home, fleettest.Options{SessionID: "01MODELROWFAIL0000"})
		f.SetSnapshot(ctl.State{Model: ctl.ModelState{Key: "z/small"}})
		f.WriteRegistry(t, os.Getpid(), time.Now())
		waitForState(t, m, f.SessionID(), ChildOnline)

		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		assert.Empty(t, m.ModelRows(ctx)) // a read that cannot run lists nothing
	})
}

func TestModelOptions(t *testing.T) {
	t.Parallel()

	t.Run("twins_union_both_registries", func(t *testing.T) {
		t.Parallel()
		m, home := newTestFleet(t, nil)
		const id = "01MODELOPTWIN0000000"
		older, newer := twinStubs(t, home, id, "model-opts-a.jsonl", "model-opts-b.jsonl")
		older.SetSnapshot(ctl.State{})
		older.Result(ctl.MethodModelsGet, ctl.ModelsData{Active: "z/small", Models: []ctl.ModelState{
			{Key: "z/small", Short: "small", Window: 100000},
			{Key: "z/micro", Short: "micro", Window: 50000},
		}})
		newer.SetSnapshot(ctl.State{})
		newer.Result(ctl.MethodModelsGet, ctl.ModelsData{Active: "a/big", Models: []ctl.ModelState{
			{Key: "a/big", Short: "big", Window: 200000},
		}})
		publishTwins(t, m, older, newer)

		opts := m.ModelOptions(t.Context())
		require.Len(t, opts, 3) // a model only one twin resolves still lists
		assert.Equal(t, "a/big", opts[0].Key)
		assert.Equal(t, "z/micro", opts[1].Key)
		assert.Equal(t, "z/small", opts[2].Key)
	})

	t.Run("unanswered_twin_drops_out", func(t *testing.T) {
		t.Parallel()
		m, home := newTestFleet(t, nil)
		const id = "01MODELOPTHOLD000000"
		older, newer := twinStubs(t, home, id, "model-hold-a.jsonl", "model-hold-b.jsonl")
		older.SetSnapshot(ctl.State{})
		older.Result(ctl.MethodModelsGet, ctl.ModelsData{Models: []ctl.ModelState{
			{Key: "z/small", Short: "small"},
		}})
		newer.SetSnapshot(ctl.State{})
		newer.Result(ctl.MethodModelsGet, ctl.ModelsData{Models: []ctl.ModelState{
			{Key: "a/big", Short: "big"},
		}})
		publishTwins(t, m, older, newer)
		newer.Hold(ctl.MethodModelsGet) // the second twin's registry read wedges

		opts := m.ModelOptions(t.Context())
		require.Len(t, opts, 1) // the wedged twin skips the union, the other stays
		assert.Equal(t, "z/small", opts[0].Key)
	})

	t.Run("shared_keys_collapse", func(t *testing.T) {
		t.Parallel()
		m, home := newTestFleet(t, nil)
		f := fleettest.New(t, home, fleettest.Options{SessionID: "01MODELOPTONE000000"})
		f.SetSnapshot(ctl.State{})
		f.Result(ctl.MethodModelsGet, ctl.ModelsData{Models: []ctl.ModelState{
			{Key: "z/small", Short: "small"},
		}})
		f.WriteRegistry(t, os.Getpid(), time.Now())
		waitForState(t, m, f.SessionID(), ChildOnline)

		opts := m.ModelOptions(t.Context())
		require.Len(t, opts, 1)
		assert.Equal(t, "z/small", opts[0].Key)
	})
}
