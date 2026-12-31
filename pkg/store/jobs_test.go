package store

import (
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// sampleJob returns a valid interval job with caller-tunable fields.
func sampleJob(name string) Job {
	return Job{
		Name:            name,
		Workspace:       "/repo",
		Prompt:          "run the checks",
		ScheduleKind:    ScheduleInterval,
		IntervalSeconds: 60,
		OnMissed:        MissSkip,
		Overlap:         OverlapRun,
		Enabled:         true,
		CreatedAt:       time.Unix(1000, 0),
	}
}

func TestJobs(t *testing.T) {
	t.Parallel()

	t.Run("roundtrip", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		next := time.Unix(5000, 0)
		id, err := st.CreateJob(ctx, Job{
			Name:                "nightly",
			Workspace:           "/repo",
			CommandPrefix:       "timeout 300",
			Prompt:              "sweep the logs",
			SpawnMode:           "session",
			SessionTarget:       "nightly",
			Model:               "p/m",
			Permission:          "allow-all",
			Tools:               "builtin:read,builtin:web_search",
			ToolsCustom:         true,
			Enabled:             true,
			ScheduleKind:        ScheduleDaily,
			DailyTime:           "09:00",
			TZ:                  "America/New_York",
			Weekdays:            "mon,fri",
			NextRunAt:           &next,
			OnMissed:            MissFireLate,
			Overlap:             OverlapSkipIfRunning,
			TimeoutMinutes:      45,
			KeepAlive:           true,
			RunWhenIdle:         true,
			IdleMaxDelaySeconds: 3600,
			TriggerCommand:      "git pull --ff-only",
			TriggerOn:           TriggerOnError,
			CreatedAt:           time.Unix(1000, 0),
		})
		require.NoError(t, err)
		assert.Positive(t, id)

		got, err := st.JobByID(ctx, id)
		require.NoError(t, err)
		assert.Equal(t, "nightly", got.Name)
		assert.Equal(t, "/repo", got.Workspace)
		assert.Equal(t, "timeout 300", got.CommandPrefix)
		assert.Equal(t, "sweep the logs", got.Prompt)
		assert.Equal(t, "session", got.SpawnMode)
		assert.Equal(t, "nightly", got.SessionTarget)
		assert.Equal(t, "p/m", got.Model)
		assert.Equal(t, "allow-all", got.Permission)
		assert.Equal(t, "builtin:read,builtin:web_search", got.Tools)
		assert.True(t, got.ToolsCustom)
		assert.True(t, got.Enabled)
		assert.Equal(t, ScheduleDaily, got.ScheduleKind)
		assert.Equal(t, "09:00", got.DailyTime)
		assert.Equal(t, "America/New_York", got.TZ)
		assert.Equal(t, "mon,fri", got.Weekdays)
		require.NotNil(t, got.NextRunAt)
		assert.Equal(t, next, *got.NextRunAt)
		assert.Equal(t, MissFireLate, got.OnMissed)
		assert.Equal(t, OverlapSkipIfRunning, got.Overlap)
		assert.Equal(t, 45, got.TimeoutMinutes)
		assert.True(t, got.KeepAlive)
		assert.True(t, got.RunWhenIdle)
		assert.Equal(t, 3600, got.IdleMaxDelaySeconds)
		assert.Equal(t, "git pull --ff-only", got.TriggerCommand)
		assert.Equal(t, TriggerOnError, got.TriggerOn)
		assert.Equal(t, time.Unix(1000, 0), got.CreatedAt)

		got.Prompt = "updated"
		got.Enabled = false
		got.ToolsCustom = false // a save that turns the flag off clears the list too
		got.Tools = ""
		require.NoError(t, st.UpdateJob(ctx, got, got.NextRunAt))
		again, err := st.JobByID(ctx, id)
		require.NoError(t, err)
		assert.Equal(t, "updated", again.Prompt)
		assert.False(t, again.Enabled)
		assert.False(t, again.ToolsCustom)
		assert.Empty(t, again.Tools)
	})

	t.Run("list_and_lookup", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		for _, name := range []string{"b", "a"} {
			_, err := st.CreateJob(ctx, sampleJob(name))
			require.NoError(t, err)
		}

		jobs, err := st.Jobs(ctx)
		require.NoError(t, err)
		require.Len(t, jobs, 2)
		assert.Equal(t, "b", jobs[0].Name) // id order
		assert.Equal(t, "a", jobs[1].Name)

		first := jobs[0]
		got, err := st.JobByID(ctx, first.ID)
		require.NoError(t, err)
		assert.Equal(t, first.Name, got.Name)

		_, err = st.JobByID(ctx, 9999)
		require.ErrorIs(t, err, ErrNotFound)
	})

	t.Run("unique_name", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		j, err := st.CreateJob(ctx, sampleJob("b"))
		require.NoError(t, err)

		_, err = st.CreateJob(ctx, sampleJob("a"))
		require.NoError(t, err)

		got, err := st.JobByID(ctx, j)
		require.NoError(t, err)
		got.Name = "a"
		err = st.UpdateJob(ctx, got, got.NextRunAt) // collides with the other row's name
		require.ErrorIs(t, err, ErrConflict)
	})

	t.Run("delete_unlinks_runs", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		id, err := st.CreateJob(ctx, sampleJob("gone"))
		require.NoError(t, err)

		jobID := id
		runID, err := st.BeginManualRun(ctx, jobID, false, 4, Run{
			JobID:     &jobID,
			Prompt:    "p",
			Trigger:   TriggerManual,
			Status:    RunOK,
			StartedAt: time.Unix(2000, 0),
		})
		require.NoError(t, err)

		require.NoError(t, st.DeleteJob(ctx, id))
		_, err = st.JobByID(ctx, id)
		require.ErrorIs(t, err, ErrNotFound)

		run, err := st.RunByID(ctx, runID)
		require.NoError(t, err) // history survives the job
		assert.Nil(t, run.JobID)

		err = st.DeleteJob(ctx, id)
		require.ErrorIs(t, err, ErrNotFound)
	})

	t.Run("queued_roundtrip", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		slot := time.Unix(5000, 0)
		id, err := st.CreateJob(ctx, Job{
			Name:         "queued sweep",
			Workspace:    "/repo",
			Prompt:       "review the diff",
			SpawnMode:    "new",
			Enabled:      true,
			Queued:       true,
			ScheduleKind: ScheduleOnce,
			NextRunAt:    &slot,
			OnMissed:     MissSkip,
			Overlap:      OverlapRun,
			KeepAlive:    true,
			RunWhenIdle:  true,
			CreatedAt:    time.Unix(1000, 0),
		})
		require.NoError(t, err)

		got, err := st.JobByID(ctx, id)
		require.NoError(t, err)
		assert.True(t, got.Queued)
		require.NotNil(t, got.NextRunAt)
		assert.True(t, got.NextRunAt.Equal(slot))

		got.Prompt = "changed"
		require.NoError(t, st.UpdateJob(ctx, got, got.NextRunAt))
		again, err := st.JobByID(ctx, id)
		require.NoError(t, err)
		assert.True(t, again.Queued)
		assert.Equal(t, "changed", again.Prompt)

		again.Queued = false // the flag clears like any other column
		require.NoError(t, st.UpdateJob(ctx, again, again.NextRunAt))
		cleared, err := st.JobByID(ctx, id)
		require.NoError(t, err)
		assert.False(t, cleared.Queued)

		other, err := st.CreateJob(ctx, sampleJob("plain"))
		require.NoError(t, err)
		plain, err := st.JobByID(ctx, other)
		require.NoError(t, err)
		assert.False(t, plain.Queued)
	})

	t.Run("prune_abandoned_queued", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		past := time.Unix(4000, 0)
		mkQueued := func(name string, enabled bool, slot *time.Time) int64 {
			j := sampleJob(name)
			j.Queued = true
			j.Enabled = enabled
			j.NextRunAt = slot
			id, err := st.CreateJob(ctx, j)
			require.NoError(t, err)
			return id
		}
		plain, err := st.CreateJob(ctx, sampleJob("plain"))
		require.NoError(t, err)
		abandoned := mkQueued("abandoned", true, nil) // crash shape: slot claimed, run gone
		waiting := mkQueued("waiting", true, &past)
		disabled := mkQueued("disabled", false, nil) // a user-disabled row survives

		// a live run keeps its queued row: its watcher may still settle it
		held := mkQueued("held", true, nil)
		jobID := held
		_, err = st.BeginManualRun(ctx, jobID, false, 4, Run{JobID: &jobID,
			Trigger: TriggerSchedule, Status: RunRunning, StartedAt: past})
		require.NoError(t, err)

		// a crash after the run settled: the row goes and the run unlinks
		crashed := mkQueued("crashed", true, nil)
		crashJob := crashed
		finished := past.Add(time.Minute)
		crashID, err := st.BeginManualRun(ctx, crashJob, false, 4, Run{JobID: &crashJob,
			Trigger: TriggerSchedule, Status: RunFailed, FinishedAt: &finished,
			StartedAt: past})
		require.NoError(t, err)

		res, err := st.PruneAbandonedQueued(ctx)
		require.NoError(t, err)
		assert.Equal(t, int64(2), res.Pruned)
		assert.Equal(t, int64(1), res.Held)     // the held row waits on its run
		assert.Equal(t, int64(1), res.Unlinked) // the crashed row's settled run

		_, err = st.JobByID(ctx, abandoned)
		require.ErrorIs(t, err, ErrNotFound)
		for _, keep := range []int64{plain, waiting, held, disabled} {
			_, err = st.JobByID(ctx, keep)
			require.NoError(t, err)
		}
		survivor, err := st.RunByID(ctx, crashID)
		require.NoError(t, err)
		assert.Nil(t, survivor.JobID) // history reads as an ad-hoc manual run
	})

	t.Run("prune_survives_orphaned_runs", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		past := time.Unix(4000, 0)

		// deleting a live fire unlinks its running row: one NULL job_id under
		// the old NOT IN turned every comparison UNKNOWN and pruned nothing
		doomed, err := st.CreateJob(ctx, sampleJob("doomed"))
		require.NoError(t, err)
		_, err = st.BeginManualRun(ctx, doomed, false, 4, Run{JobID: &doomed,
			Trigger: TriggerSchedule, Status: RunRunning, StartedAt: past})
		require.NoError(t, err)
		require.NoError(t, st.DeleteJob(ctx, doomed))

		j := sampleJob("abandoned") // unrelated queued row in the crash shape
		j.Queued = true
		abandoned, err := st.CreateJob(ctx, j)
		require.NoError(t, err)

		res, err := st.PruneAbandonedQueued(ctx)
		require.NoError(t, err)
		assert.Equal(t, int64(1), res.Pruned)
		assert.Zero(t, res.Held)     // the orphan run holds no job's seat
		assert.Zero(t, res.Unlinked) // the abandoned row has no runs of its own

		_, err = st.JobByID(ctx, abandoned)
		require.ErrorIs(t, err, ErrNotFound)

		runs, err := st.Runs(ctx, 0, 10)
		require.NoError(t, err)
		require.Len(t, runs, 1) // the orphaned live run survives untouched
		assert.Nil(t, runs[0].JobID)
		assert.Equal(t, RunRunning, runs[0].Status)
	})

	t.Run("due_jobs_filter_and_order", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		now := time.Unix(10000, 0)
		mk := func(name string, enabled bool, next *time.Time) int64 {
			j := sampleJob(name)
			j.Enabled = enabled
			j.NextRunAt = next
			id, err := st.CreateJob(ctx, j)
			require.NoError(t, err)
			return id
		}
		old := now.Add(-10 * time.Second)
		older := now.Add(-60 * time.Second)
		future := now.Add(time.Minute)

		mk("disabled_due", false, &old)
		mk("future_enabled", true, &future)
		noNext := sampleJob("no_next")
		noNext.NextRunAt = nil
		_, err := st.CreateJob(ctx, noNext)
		require.NoError(t, err)
		mk("later_due", true, &old)
		first := mk("earlier_due", true, &older)

		due, err := st.DueJobs(ctx, now)
		require.NoError(t, err)
		require.Len(t, due, 2) // oldest slot first
		assert.Equal(t, "earlier_due", due[0].Name)
		assert.Equal(t, first, due[0].ID)
		assert.Equal(t, "later_due", due[1].Name)

		early, err := st.EarliestNextRun(ctx)
		require.NoError(t, err)
		require.NotNil(t, early)
		assert.True(t, early.Equal(older))
	})

	t.Run("epoch_slot_roundtrips", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		// the epoch stores as 0, which must read back as a slot, never as no slot
		epoch := time.Unix(0, 0)
		j := sampleJob("epoch")
		j.ScheduleKind = ScheduleOnce
		j.IntervalSeconds = 0
		j.NextRunAt = &epoch
		id, err := st.CreateJob(ctx, j)
		require.NoError(t, err)

		got, err := st.JobByID(ctx, id)
		require.NoError(t, err)
		require.NotNil(t, got.NextRunAt)
		assert.True(t, got.NextRunAt.Equal(epoch))

		due, err := st.DueJobs(ctx, time.Unix(2000, 0))
		require.NoError(t, err)
		require.Len(t, due, 1) // the stored zero is due like any slot
		require.NotNil(t, due[0].NextRunAt)
		assert.True(t, due[0].NextRunAt.Equal(epoch))

		earliest, err := st.EarliestNextRun(ctx)
		require.NoError(t, err)
		require.NotNil(t, earliest)
		assert.True(t, earliest.Equal(epoch))

		// a zero query time is no time at all, never the stored zero slot
		notDue, err := st.DueJobs(ctx, time.Time{})
		require.NoError(t, err)
		assert.Empty(t, notDue)
		_, _, claimed, err := st.StartScheduledFire(ctx, id, time.Time{}, nil, false, 4,
			Run{JobID: &id, Trigger: TriggerSchedule, Status: RunRunning, StartedAt: time.Unix(2000, 0)})
		require.NoError(t, err)
		assert.False(t, claimed)

		// the stored zero claims like any slot and clears on a fired one-shot
		jobID := id
		runID, status, claimed, err := st.StartScheduledFire(ctx, jobID, epoch, nil,
			false, 4, Run{JobID: &jobID, Trigger: TriggerSchedule, Status: RunRunning,
				StartedAt: time.Unix(2000, 0)})
		require.NoError(t, err)
		require.True(t, claimed)
		assert.Equal(t, RunRunning, status)
		assert.Positive(t, runID)

		cleared, err := st.JobByID(ctx, id)
		require.NoError(t, err)
		assert.Nil(t, cleared.NextRunAt)

		// a full-row save re-arms the epoch and a later save names the stored
		// zero as its expectation: it is a slot, never absence
		got, err = st.JobByID(ctx, id)
		require.NoError(t, err)
		got.NextRunAt = &epoch
		require.NoError(t, st.UpdateJob(ctx, got, nil))
		got, err = st.JobByID(ctx, id)
		require.NoError(t, err)
		require.NotNil(t, got.NextRunAt)
		got.Prompt = "edited"
		require.NoError(t, st.UpdateJob(ctx, got, got.NextRunAt))
	})

	t.Run("zero_time_means_no_slot", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		// a pointer to the zero time encodes like nil: absent, never due
		j := sampleJob("zero")
		j.ScheduleKind = ScheduleOnce
		j.IntervalSeconds = 0
		j.NextRunAt = &time.Time{}
		id, err := st.CreateJob(ctx, j)
		require.NoError(t, err)

		got, err := st.JobByID(ctx, id)
		require.NoError(t, err)
		assert.Nil(t, got.NextRunAt)

		due, err := st.DueJobs(ctx, time.Unix(2000, 0))
		require.NoError(t, err)
		assert.Empty(t, due)

		earliest, err := st.EarliestNextRun(ctx)
		require.NoError(t, err)
		assert.Nil(t, earliest)
	})

	t.Run("scheduled_fire_claims_slot", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		slot := time.Unix(10000, 0)
		id, err := st.CreateJob(ctx, sampleJob("claim"))
		require.NoError(t, err)
		jobID := id
		slotTime := slot
		j := sampleJob("claim")
		j.ID = jobID
		j.NextRunAt = &slotTime
		require.NoError(t, st.UpdateJob(ctx, j, nil)) // the stored row has no slot yet

		next := slot.Add(time.Minute)
		runID, status, claimed, err := st.StartScheduledFire(ctx, jobID, slot, &next,
			false, 4, Run{JobID: &jobID, Trigger: TriggerSchedule, Status: RunRunning,
				StartedAt: slot})
		require.NoError(t, err)
		require.True(t, claimed)
		assert.Equal(t, RunRunning, status)
		assert.Positive(t, runID)

		// the schedule advanced, so replaying the same slot claims nothing
		_, _, claimed, err = st.StartScheduledFire(ctx, jobID, slot, &next,
			false, 4, Run{JobID: &jobID, Trigger: TriggerSchedule,
				Status: RunRunning, StartedAt: slot})
		require.NoError(t, err)
		assert.False(t, claimed)

		got, err := st.JobByID(ctx, id)
		require.NoError(t, err)
		require.NotNil(t, got.NextRunAt)
		assert.True(t, got.NextRunAt.Equal(next))

		// clearing to NULL (a fired one-shot) claims the old value again
		_, _, claimed, err = st.StartScheduledFire(ctx, jobID, next, nil,
			false, 4, Run{JobID: &jobID, Trigger: TriggerSchedule,
				Status: RunRunning, StartedAt: next})
		require.NoError(t, err)
		require.True(t, claimed)
		got, err = st.JobByID(ctx, id)
		require.NoError(t, err)
		assert.Nil(t, got.NextRunAt)

		runs, err := st.Runs(ctx, jobID, 10)
		require.NoError(t, err)
		require.Len(t, runs, 2)
	})

	t.Run("update_conflicts_after_claim", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		slot := time.Unix(10000, 0)
		id, err := st.CreateJob(ctx, sampleJob("racedit"))
		require.NoError(t, err)
		jobID := id
		j := sampleJob("racedit")
		j.ID = jobID
		j.NextRunAt = &slot
		require.NoError(t, st.UpdateJob(ctx, j, nil))

		// a save read the row, then a scheduled fire claimed the slot before
		// the write landed: the claim advanced the stored slot
		got, err := st.JobByID(ctx, id)
		require.NoError(t, err)
		next := slot.Add(time.Minute)
		_, _, claimed, err := st.StartScheduledFire(ctx, jobID, slot, &next,
			false, 4, Run{JobID: &jobID, Trigger: TriggerSchedule,
				Status: RunRunning, StartedAt: slot})
		require.NoError(t, err)
		require.True(t, claimed)

		// the stale full-row save refuses instead of restoring the old slot
		got.Prompt = "stale edit"
		err = st.UpdateJob(ctx, got, got.NextRunAt)
		require.ErrorIs(t, err, ErrConflict)
		row, err := st.JobByID(ctx, id)
		require.NoError(t, err)
		require.NotNil(t, row.NextRunAt)
		assert.True(t, row.NextRunAt.Equal(next)) // the claimed slot stands
		assert.Equal(t, "run the checks", row.Prompt)

		// a save built on a fresh read applies
		row.Prompt = "fresh edit"
		require.NoError(t, st.UpdateJob(ctx, row, row.NextRunAt))
		row, err = st.JobByID(ctx, id)
		require.NoError(t, err)
		assert.Equal(t, "fresh edit", row.Prompt)
	})

	t.Run("update_never_rearms_fired_once", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		slot := time.Unix(10000, 0)
		id, err := st.CreateJob(ctx, sampleJob("once"))
		require.NoError(t, err)
		jobID := id
		j := sampleJob("once")
		j.ID = jobID
		j.ScheduleKind = ScheduleOnce
		j.IntervalSeconds = 0
		j.NextRunAt = &slot
		require.NoError(t, st.UpdateJob(ctx, j, nil))

		// the claim clears a fired one-shot's slot, the shape the editor's
		// stale copy no longer matches
		got, err := st.JobByID(ctx, id)
		require.NoError(t, err)
		_, _, claimed, err := st.StartScheduledFire(ctx, jobID, slot, nil,
			false, 4, Run{JobID: &jobID, Trigger: TriggerSchedule,
				Status: RunRunning, StartedAt: slot})
		require.NoError(t, err)
		require.True(t, claimed)

		// saving that stale copy cannot rearm the fire
		got.Prompt = "stale edit"
		err = st.UpdateJob(ctx, got, got.NextRunAt)
		require.ErrorIs(t, err, ErrConflict)
		row, err := st.JobByID(ctx, id)
		require.NoError(t, err)
		assert.Nil(t, row.NextRunAt)
		runs, err := st.Runs(ctx, jobID, 10)
		require.NoError(t, err)
		assert.Len(t, runs, 1) // the claim's run, no duplicate fire
	})

	t.Run("update_without_slot_expects_null", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		// a slotless row saves while its NULL stands and conflicts once a
		// slot appears behind the save's back
		id, err := st.CreateJob(ctx, sampleJob("parked"))
		require.NoError(t, err)
		got, err := st.JobByID(ctx, id)
		require.NoError(t, err)
		got.Prompt = "edited"
		require.NoError(t, st.UpdateJob(ctx, got, got.NextRunAt))

		slot := time.Unix(10000, 0)
		got.NextRunAt = &slot
		require.NoError(t, st.UpdateJob(ctx, got, nil)) // arming expects the NULL

		got.Prompt = "stale edit"
		err = st.UpdateJob(ctx, got, nil)
		require.ErrorIs(t, err, ErrConflict)
	})

	t.Run("update_missing_row", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		id, err := st.CreateJob(ctx, sampleJob("gone"))
		require.NoError(t, err)
		got, err := st.JobByID(ctx, id)
		require.NoError(t, err)
		require.NoError(t, st.DeleteJob(ctx, id))

		got.Prompt = "edited"
		err = st.UpdateJob(ctx, got, got.NextRunAt)
		require.ErrorIs(t, err, ErrNotFound)
	})

	t.Run("scheduled_fire_overlap_skips", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		slot := time.Unix(10000, 0)
		id, err := st.CreateJob(ctx, sampleJob("overlap"))
		require.NoError(t, err)

		next := slot.Add(time.Minute)
		slotTime := slot
		jobID := id
		j := sampleJob("overlap")
		j.ID = jobID
		j.NextRunAt = &slotTime
		require.NoError(t, st.UpdateJob(ctx, j, nil))

		live := Run{JobID: &jobID, Trigger: TriggerSchedule, Status: RunRunning,
			StartedAt: slot}
		runID, status, claimed, err := st.StartScheduledFire(ctx, jobID, slot, &next,
			false, 4, live)
		require.NoError(t, err)
		require.True(t, claimed)
		assert.Equal(t, RunRunning, status)

		follow := next.Add(time.Minute)
		run2, status, claimed, err := st.StartScheduledFire(ctx, jobID, next,
			&follow, true, 4, live)
		require.NoError(t, err)
		require.True(t, claimed)
		assert.Equal(t, RunSkipped, status)

		skipped, err := st.RunByID(ctx, run2)
		require.NoError(t, err)
		assert.Equal(t, RunSkipped, skipped.Status)
		assert.NotEmpty(t, skipped.Error)
		require.NotNil(t, skipped.FinishedAt)
		assert.False(t, skipped.FinishedAt.Before(skipped.StartedAt))

		// once the live run settles, the fire goes through again
		live.ID = runID
		live.Status = RunOK
		fin := time.Unix(11000, 0)
		live.FinishedAt = &fin
		require.NoError(t, st.UpdateRun(ctx, live))

		// a fresh fire starts live: the caller's pre-set status is honored, so
		// reset it instead of reusing the settled row's values
		live.Status = RunRunning
		live.FinishedAt = nil
		run3, status, claimed, err := st.StartScheduledFire(ctx, jobID,
			follow, nil, true, 4, live)
		require.NoError(t, err)
		require.True(t, claimed)
		assert.Equal(t, RunRunning, status)
		assert.Positive(t, run3)
	})

	t.Run("global_run_cap", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		slot := time.Unix(10000, 0)
		id, err := st.CreateJob(ctx, sampleJob("capped"))
		require.NoError(t, err)

		slotTime := slot
		jobID := id
		j := sampleJob("capped")
		j.ID = jobID
		j.NextRunAt = &slotTime
		require.NoError(t, st.UpdateJob(ctx, j, nil))

		other := id + 1
		live := Run{JobID: &other, Trigger: TriggerSchedule, Status: RunRunning,
			StartedAt: slot}
		_, _, claimed, err := st.StartScheduledFire(ctx, jobID, slot, nil,
			false, 4, live)
		require.NoError(t, err)
		require.True(t, claimed)

		// one live run at the cap of 1 flips this fire to skipped; the claim
		// above cleared the stored slot, so this write expects it gone
		next := slot.Add(time.Minute)
		j.NextRunAt = &next
		require.NoError(t, st.UpdateJob(ctx, j, nil))
		run2, status, claimed, err := st.StartScheduledFire(ctx, jobID, next, nil,
			false, 1, live)
		require.NoError(t, err)
		require.True(t, claimed)
		assert.Equal(t, RunSkipped, status)
		row, err := st.RunByID(ctx, run2)
		require.NoError(t, err)
		assert.Contains(t, row.Error, "global run limit")
		require.NotNil(t, row.FinishedAt)
	})

	t.Run("preskipped_row_stores_finish", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		slot := time.Unix(10000, 0)
		id, err := st.CreateJob(ctx, sampleJob("preskipped"))
		require.NoError(t, err)
		jobID := id
		j := sampleJob("preskipped")
		j.ID = jobID
		j.NextRunAt = &slot
		require.NoError(t, st.UpdateJob(ctx, j, nil))

		// the scheduler's skip shape: a terminal row with no finish time yet
		run := Run{JobID: &jobID, Trigger: TriggerSchedule, Status: RunSkipped,
			StartedAt: slot, Error: "skipped: one-shot missed its slot"}
		runID, status, claimed, err := st.StartScheduledFire(ctx, jobID, slot, nil,
			false, 4, run)
		require.NoError(t, err)
		require.True(t, claimed)
		assert.Equal(t, RunSkipped, status)

		got, err := st.RunByID(ctx, runID)
		require.NoError(t, err)
		assert.Equal(t, RunSkipped, got.Status)
		require.NotNil(t, got.FinishedAt)
		assert.False(t, got.FinishedAt.Before(got.StartedAt))
	})

	t.Run("manual_run_guards", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		id, err := st.CreateJob(ctx, sampleJob("manual"))
		require.NoError(t, err)

		now := time.Unix(10000, 0)
		jobID := id
		run1, err := st.BeginManualRun(ctx, jobID, true, 2, Run{JobID: &jobID,
			Trigger: TriggerManual, Status: RunRunning, StartedAt: now})
		require.NoError(t, err)
		assert.Positive(t, run1)

		_, err = st.BeginManualRun(ctx, jobID, true, 2, Run{JobID: &jobID,
			Trigger: TriggerManual, Status: RunRunning, StartedAt: now})
		require.ErrorIs(t, err, ErrLiveRun) // skip-if-running refuses

		// a second distinct job still fits under the global cap
		id2, err := st.CreateJob(ctx, sampleJob("other"))
		require.NoError(t, err)
		jobID2 := id2
		_, err = st.BeginManualRun(ctx, jobID2, false, 1, Run{JobID: &jobID2,
			Trigger: TriggerManual, Status: RunRunning, StartedAt: now})
		require.ErrorIs(t, err, ErrCapacity)

		// runs do not block manual fires when the policy allows them
		_, err = st.BeginManualRun(ctx, jobID, false, 4, Run{JobID: &jobID,
			Trigger: TriggerManual, Status: RunRunning, StartedAt: now})
		require.NoError(t, err)
	})

	t.Run("manual_run_deleted_job", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		id, err := st.CreateJob(ctx, sampleJob("raced"))
		require.NoError(t, err)
		require.NoError(t, st.DeleteJob(ctx, id))

		// the fire's read landed before the delete won the race: refuse rather
		// than record history pointing at a gone job
		jobID := id
		_, err = st.BeginManualRun(ctx, jobID, false, 4, Run{JobID: &jobID,
			Trigger: TriggerManual, Status: RunRunning, StartedAt: time.Unix(2000, 0)})
		require.ErrorIs(t, err, ErrNotFound)

		runs, err := st.Runs(ctx, 0, 10)
		require.NoError(t, err)
		assert.Empty(t, runs)
	})

	t.Run("manual_run_delete_race", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		// one connection orders the fire's check against a concurrent delete,
		// whichever commits first wins and no run ever dangles off a gone job
		const maxConcurrent = 100
		for i := range 20 {
			id, err := st.CreateJob(ctx, sampleJob(fmt.Sprintf("raced-%d", i)))
			require.NoError(t, err)
			jobID := id
			run := Run{Trigger: TriggerManual, Status: RunRunning, StartedAt: time.Unix(2000, 0)}

			var (
				wg      sync.WaitGroup
				fireErr error
				delErr  error
			)
			wg.Add(2)
			go func() {
				defer wg.Done()
				_, fireErr = st.BeginManualRun(ctx, jobID, false, maxConcurrent, run)
			}()
			go func() {
				defer wg.Done()
				delErr = st.DeleteJob(ctx, jobID)
			}()
			wg.Wait()

			require.NoError(t, delErr)
			if fireErr != nil {
				require.ErrorIs(t, fireErr, ErrNotFound)
			}
		}

		runs, err := st.Runs(ctx, 0, 100)
		require.NoError(t, err)
		for _, r := range runs {
			assert.Nil(t, r.JobID)
		}
	})

	t.Run("manual_run_jobless", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		// an ad-hoc run stands alone, no job row needed
		runID, err := st.BeginManualRun(ctx, 0, false, 4, Run{
			Trigger: TriggerManual, Status: RunOK, StartedAt: time.Unix(2000, 0)})
		require.NoError(t, err)

		run, err := st.RunByID(ctx, runID)
		require.NoError(t, err)
		assert.Nil(t, run.JobID)
	})

	t.Run("fail_interrupted_runs", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		id, err := st.CreateJob(ctx, sampleJob("swept"))
		require.NoError(t, err)

		now := time.Unix(10000, 0)
		jobID := id
		mkRun := func(status string) Run {
			runID, err := st.BeginManualRun(ctx, jobID, false, 10, Run{JobID: &jobID,
				Trigger: TriggerSchedule, Status: status, StartedAt: now})
			require.NoError(t, err)
			run, err := st.RunByID(ctx, runID)
			require.NoError(t, err)
			return run
		}
		live := mkRun(RunRunning)
		awaiting := mkRun(RunAwaitingInput)
		done := mkRun(RunOK)

		n, err := st.FailInterruptedRuns(ctx, now.Add(time.Minute), "interrupted by a service restart")
		require.NoError(t, err)
		assert.Equal(t, int64(2), n)

		for runID, want := range map[int64]string{live.ID: RunFailed,
			awaiting.ID: RunFailed, done.ID: RunOK} {
			run, err := st.RunByID(ctx, runID)
			require.NoError(t, err)
			assert.Equal(t, want, run.Status)
			if want == RunFailed {
				assert.Contains(t, run.Error, "interrupted by a service restart")
				require.NotNil(t, run.FinishedAt)
			}
		}
	})

	t.Run("prune_runs_age_and_count", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		id, err := st.CreateJob(ctx, sampleJob("pruned"))
		require.NoError(t, err)
		jobID := id

		base := time.Unix(10000, 0)
		for i := range 5 {
			_, err := st.BeginManualRun(ctx, jobID, false, 10, Run{JobID: &jobID,
				Trigger: TriggerSchedule, Status: RunOK,
				StartedAt: base.Add(time.Duration(i) * time.Minute)})
			require.NoError(t, err)
		}

		// the age cutoff keeps the row that starts exactly at it
		n, err := st.PruneRuns(ctx, base.Add(2*time.Minute), 0)
		require.NoError(t, err)
		assert.Equal(t, int64(2), n) // rows starting before the cutoff

		// a count cap above the remaining rows prunes nothing
		n, err = st.PruneRuns(ctx, time.Unix(0, 0), 3)
		require.NoError(t, err)
		assert.Zero(t, n)

		// the count cap trims from the oldest side
		n, err = st.PruneRuns(ctx, time.Unix(0, 0), 2)
		require.NoError(t, err)
		assert.Equal(t, int64(1), n)

		runs, err := st.Runs(ctx, jobID, 10)
		require.NoError(t, err)
		require.Len(t, runs, 2)
		assert.Greater(t, runs[0].StartedAt, runs[1].StartedAt) // newest first
	})

	t.Run("prune_runs_spare_live", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		id, err := st.CreateJob(ctx, sampleJob("spared"))
		require.NoError(t, err)
		jobID := id

		base := time.Unix(10000, 0)
		mk := func(status string, started time.Time) int64 {
			runID, err := st.BeginManualRun(ctx, jobID, false, 10, Run{JobID: &jobID,
				Trigger: TriggerSchedule, Status: status, StartedAt: started})
			require.NoError(t, err)
			return runID
		}
		mk(RunOK, base.Add(-3*time.Hour))
		running := mk(RunRunning, base.Add(-2*time.Hour))
		mk(RunOK, base.Add(-time.Hour))
		awaiting := mk(RunAwaitingInput, base.Add(-30*time.Minute))
		mk(RunOK, base.Add(time.Hour))
		mk(RunOK, base.Add(2*time.Hour))
		live := mk(RunRunning, base.Add(3*time.Hour))
		// a status this binary does not know (a newer one wrote it) is never touched
		unknown := mk("paused", base.Add(-4*time.Hour))

		// the age prune takes only terminal rows, however old the live ones are
		n, err := st.PruneRuns(ctx, base, 0)
		require.NoError(t, err)
		assert.Equal(t, int64(2), n)

		// the cap counts terminal rows only, live ones take no keep slot:
		// the oldest remaining terminal row goes
		n, err = st.PruneRuns(ctx, time.Time{}, 1)
		require.NoError(t, err)
		assert.Equal(t, int64(1), n)

		runs, err := st.Runs(ctx, jobID, 100)
		require.NoError(t, err)
		require.Len(t, runs, 5)
		// newest row first by id, so the late-seeded unknown status leads
		assert.Equal(t, "paused", runs[0].Status)
		assert.Equal(t, RunRunning, runs[1].Status) // still live
		assert.Nil(t, runs[1].FinishedAt)
		assert.Equal(t, RunOK, runs[2].Status) // the one terminal row the cap kept
		assert.Equal(t, RunAwaitingInput, runs[3].Status)
		assert.Equal(t, RunRunning, runs[4].Status)

		// the surviving live rows still count: skip-if-running refuses a new fire
		_, err = st.BeginManualRun(ctx, jobID, true, 10, Run{JobID: &jobID,
			Trigger: TriggerSchedule, Status: RunRunning, StartedAt: base.Add(4 * time.Hour)})
		require.ErrorIs(t, err, ErrLiveRun)

		// a later sweep still cannot take the live or unknown rows
		n, err = st.PruneRuns(ctx, base.Add(4*time.Hour), 0)
		require.NoError(t, err)
		assert.Equal(t, int64(1), n)

		// the watchers keep writing until their terminal outcome lands
		for _, runID := range []int64{running, awaiting, live, unknown} {
			run, err := st.RunByID(ctx, runID)
			require.NoError(t, err)
			fin := base.Add(5 * time.Hour)
			run.Status = RunOK
			run.FinishedAt = &fin
			require.NoError(t, st.UpdateRun(ctx, run))
		}

		// settled rows are retention's to take again
		n, err = st.PruneRuns(ctx, base.Add(6*time.Hour), 0)
		require.NoError(t, err)
		assert.Equal(t, int64(4), n)
		runs, err = st.Runs(ctx, jobID, 100)
		require.NoError(t, err)
		assert.Empty(t, runs)
	})

	t.Run("run_roundtrip", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		id, err := st.CreateJob(ctx, sampleJob("runs"))
		require.NoError(t, err)

		started := time.Unix(5000, 0)
		jobID := id
		runID, err := st.BeginManualRun(ctx, jobID, false, 4, Run{JobID: &jobID,
			Prompt: "do it", Trigger: TriggerSchedule, Status: RunRunning,
			StartedAt: started})
		require.NoError(t, err)

		run, err := st.RunByID(ctx, runID)
		require.NoError(t, err)
		assert.Equal(t, jobID, *run.JobID)
		assert.Empty(t, run.SessionID)
		assert.Equal(t, "do it", run.Prompt)
		assert.Equal(t, TriggerSchedule, run.Trigger)
		assert.Equal(t, RunRunning, run.Status)
		assert.True(t, run.StartedAt.Equal(started))
		assert.Nil(t, run.FinishedAt)

		run.SessionID = "01SESS"
		fin := time.Unix(5100, 0)
		run.FinishedAt = &fin
		run.Status = RunOK
		require.NoError(t, st.UpdateRun(ctx, run))

		got, err := st.RunByID(ctx, runID)
		require.NoError(t, err)
		assert.Equal(t, "01SESS", got.SessionID)
		require.NotNil(t, got.FinishedAt)
		assert.True(t, got.FinishedAt.Equal(fin))
		assert.Equal(t, RunOK, got.Status)

		// the zero finished time writes back as NULL
		run.Status = RunRunning
		run.FinishedAt = nil
		require.NoError(t, st.UpdateRun(ctx, run))
		got, err = st.RunByID(ctx, runID)
		require.NoError(t, err)
		assert.Nil(t, got.FinishedAt)

		// a terminal update without a finish stamps the start, so a watcher that
		// forgets the stamp still leaves a complete row
		run.Status = RunFailed
		require.NoError(t, st.UpdateRun(ctx, run))
		got, err = st.RunByID(ctx, runID)
		require.NoError(t, err)
		require.NotNil(t, got.FinishedAt)
		assert.True(t, got.FinishedAt.Equal(started))
	})
}

func TestResolveSuccessor(t *testing.T) {
	t.Parallel()

	// a rebind chain deep enough to catch any fixed hop limit
	const newest = 24
	gen := func(n int) string { return fmt.Sprintf("01GEN%02d", n) }
	chain := make(map[string]string, newest)
	for i := range newest {
		chain[gen(i)] = gen(i + 1)
	}

	tests := []struct {
		name       string
		successors map[string]string
		from       string
		want       string
	}{
		{
			name:       "no_rebinds",
			successors: map[string]string{},
			from:       "01A",
			want:       "",
		},
		{
			name:       "unrelated_session",
			successors: map[string]string{"01A": "01B"},
			from:       "01Z",
			want:       "",
		},
		{
			name:       "single_hop",
			successors: map[string]string{"01A": "01B"},
			from:       "01A",
			want:       "01B",
		},
		{
			name:       "long_chain",
			successors: chain,
			from:       gen(0),
			want:       gen(newest),
		},
		{
			name:       "mid_chain",
			successors: chain,
			from:       gen(newest / 2),
			want:       gen(newest),
		},
		{
			name:       "self_loop",
			successors: map[string]string{"01A": "01A"},
			from:       "01A",
			want:       "",
		},
		{
			name:       "cycle_back_to_origin",
			successors: map[string]string{"01A": "01B", "01B": "01C", "01C": "01A"},
			from:       "01A",
			want:       "01C",
		},
		{
			name:       "cycle_off_origin",
			successors: map[string]string{"01A": "01B", "01B": "01C", "01C": "01D", "01D": "01C"},
			from:       "01A",
			want:       "01D",
		},
		{
			name:       "entry_inside_cycle",
			successors: map[string]string{"01C": "01D", "01D": "01C"},
			from:       "01D",
			want:       "01C",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			assert.Equal(t, tt.want, resolveSuccessor(tt.successors, tt.from))
		})
	}
}

func TestBackfillTerminalFinishes(t *testing.T) {
	t.Parallel()

	t.Run("stamps_only_unfinished_terminal", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		id, err := st.CreateJob(ctx, sampleJob("backfill"))
		require.NoError(t, err)
		jobID := id
		started := time.Unix(1000, 0)
		for _, status := range []string{RunOK, RunFailed, RunTimeout, RunSkipped, RunRunning} {
			_, err := st.BeginManualRun(ctx, jobID, false, 10, Run{JobID: &jobID,
				Trigger: TriggerSchedule, Status: status, StartedAt: started})
			require.NoError(t, err)
		}
		// age every terminal row back to the pre-stamp shape by hand
		_, err = st.db.ExecContext(ctx, `UPDATE runs SET finished_at = 0
			WHERE `+terminalRunFilter)
		require.NoError(t, err)

		n, err := st.BackfillTerminalFinishes(ctx)
		require.NoError(t, err)
		assert.Equal(t, int64(4), n)

		// a second pass finds nothing left to do
		n, err = st.BackfillTerminalFinishes(ctx)
		require.NoError(t, err)
		assert.Zero(t, n)

		runs, err := st.Runs(ctx, jobID, 100)
		require.NoError(t, err)
		require.Len(t, runs, 5)
		for _, run := range runs {
			if run.Status == RunRunning {
				assert.Nil(t, run.FinishedAt)
				continue
			}
			require.NotNil(t, run.FinishedAt)
			assert.True(t, run.FinishedAt.Equal(started))
		}
	})
}
