package sched

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/jentfoo/ajent-swarm/pkg/store"
)

// gateJob is a due one-shot whose pre-run gate spins until the marker file
// exists, then sleeps: a gate only its budget or a shutdown can end.
func gateJob(marker string, mutate func(*store.Job)) func(*store.Job) {
	return func(j *store.Job) {
		j.ScheduleKind = store.ScheduleOnce
		j.IntervalSeconds = 0
		slot := time.Now()
		j.NextRunAt = &slot
		j.TriggerCommand = fmt.Sprintf("while [ ! -e %q ]; do sleep 0.01; done; sleep 30", marker)
		if mutate != nil {
			mutate(j)
		}
	}
}

func TestGateBudget(t *testing.T) {
	// not parallel: the budget case shrinks timeoutUnit

	t.Run("gate_holding_past_budget_times_out", func(t *testing.T) {
		shrinkTimeout(t)
		h := newHarness(t, nil)
		marker := filepath.Join(t.TempDir(), "release")
		// thirty shrunk units: the gate opens, then the budget runs out under it
		id := h.addJob("budgeted gate", gateJob(marker, func(j *store.Job) {
			j.TimeoutMinutes = 30
		}))
		h.start(t.Context())

		run := h.waitForRun(id, store.RunTimeout)
		assert.Equal(t, gateTimeoutNote, run.Error)
		assert.Zero(t, h.launchCount()) // the budget never reached the launch
		require.NoError(t, os.WriteFile(marker, nil, 0o600))
	})

	t.Run("shutdown_interrupts_a_hung_gate", func(t *testing.T) {
		h := newHarness(t, nil)
		marker := filepath.Join(t.TempDir(), "release")
		id := h.addJob("hung gate", gateJob(marker, func(j *store.Job) {
			j.TimeoutMinutes = 0 // unbounded: only shutdown can end it
		}))
		h.start(t.Context())

		// the claim inserts the running row before the gate starts, so once
		// it shows, Stop must not wait out the sleep inside the gate
		h.waitForRun(id, store.RunRunning)
		stopped := make(chan struct{})
		go func() {
			h.sched.Stop()
			close(stopped)
		}()
		select {
		case <-stopped:
		case <-time.After(settleWindow):
			t.Fatal("Stop waited out a hung gate")
		}
		run := h.waitForRun(id, store.RunFailed)
		assert.Equal(t, interruptedNote, run.Error)
		assert.Zero(t, h.launchCount())
	})
}
