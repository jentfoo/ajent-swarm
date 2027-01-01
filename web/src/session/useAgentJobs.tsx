import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import type { ReactNode } from 'react'

import { ApiError } from '../api/client'
import { describeError } from '../api/errors'
import { sessions as sessionAPI } from '../api/endpoints'
import type { ActivityRow, AgentJob, Segment } from '../api/types'
import { useInFlight } from '../hooks/primitives/useInFlight'
import { useLatestRequest } from '../hooks/primitives/useLatestRequest'
import { usePoll } from '../hooks/usePoll'
import { useToastFn } from '../ui/toastContext'
import { jobsLive } from './subAgents'

// Re-list cadence while jobs are live: elapsed values and statuses move.
const pollLiveMs = 3_000

// AgentJobs is what the sub-agent surfaces need from the pull listing:
// records keyed by job id (sub-N, the activity row key) plus the guarded
// stop fire. Rows and counts stay the push channels, this only adds the
// per-job status, elapsed and stop affordances.
export interface AgentJobs {
  byId: Map<string, AgentJob>
  // false once upstream answered unavailable (no sub-agent wiring): the job
  // surfaces hide and the badge keeps its prose fallback, never an error.
  available: boolean
  // stop cancels one job by id, or every in-flight job when id is absent.
  stop: (id?: string) => void
  // stopping marks a stop request on the wire, so repeat clicks queue nothing.
  stopping: boolean
}

// useAgentJobs re-lists a session's sub-agent jobs while any job is live
// (chips visible or tallies nonzero) and right after a stop, per the pull
// contract: no event family carries job records, so reconnect needs no
// re-sync beyond the next list. A listing failure keeps the last records up,
// the coded unavailable answer alone hides the surfaces, and a refused stop
// toasts through the scoped context.
export function useAgentJobs(
  sessionId: string,
  activity: ActivityRow[] | undefined,
  segments: Segment[] | undefined,
): AgentJobs {
  const onToast = useToastFn()
  const [byId, setById] = useState<Map<string, AgentJob>>(() => new Map())
  const [available, setAvailable] = useState(true)
  const flight = useInFlight()
  const live = jobsLive(activity, segments)

  // only the newest reply commits, two overlapping reads (a cadence tick
  // racing a stop's relist) must never land an older reply last, and the
  // teardown invalidate drops a reply still in flight
  const latest = useLatestRequest()

  // list reads one listing, the coded unavailable answer alone hides the
  // surfaces, everything else stays silent since rows and counts stay
  // truthful via push.
  const list = useCallback(() => {
    void latest
      .run((signal) => sessionAPI.agents(sessionId, signal))
      .then((res) => {
        if (res === null) return // superseded or the pull was torn down
        setById(new Map((res.jobs ?? []).map((job) => [job.id, job])))
      })
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.code === 'unavailable') setAvailable(false)
      })
  }, [latest, sessionId])

  usePoll(list, pollLiveMs, undefined, live && available)

  // a session change retires any listing still in flight, so a parked reply
  // for the previous session can never land in the new one's state
  useEffect(() => () => latest.invalidate(), [latest, sessionId])

  const stop = useCallback(
    (id?: string) => {
      if (!flight.enter()) return
      sessionAPI
        .stopAgents(sessionId, id === undefined ? { all: true } : { id })
        .then(() => list()) // fresh records right after a stop
        .catch((err: unknown) => {
          onToast(describeError(err, 'Stop failed.'), 'error')
        })
        .finally(() => flight.leave())
    },
    [flight, sessionId, onToast, list],
  )

  return { byId, available, stop, stopping: flight.busy }
}

// AgentJobsContext scopes one session's pull listing to its live transcript:
// the streaming block provides it, the poll card under it reads the record
// status, elapsed and stop. Committed cards under EntryBlock read undefined
// (they never render a job's own row), preserving that behavior.
const AgentJobsContext = createContext<AgentJobs | undefined>(undefined)

export function AgentJobsProvider({
  jobs,
  children,
}: {
  jobs: AgentJobs | undefined
  children: ReactNode
}) {
  return <AgentJobsContext.Provider value={jobs}>{children}</AgentJobsContext.Provider>
}

// useAgentJobsListing reads the scoped listing, undefined outside a provider.
export function useAgentJobsListing(): AgentJobs | undefined {
  return useContext(AgentJobsContext)
}
