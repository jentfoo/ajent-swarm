import { useCallback, useState } from 'react'

import { describeError } from '../api/errors'
import { sessions as sessionAPI } from '../api/endpoints'
import { useInFlight } from './primitives/useInFlight'
import { useSwarm } from '../providers/swarm'

// useStop is the one session-stop path: POST the stop endpoint (it escalates
// on its own, /exit first then signals for swarm children), then refresh the
// roster so rows re-badge now. A pid targets one explicit instance, the twin
// card or row that pid names; without one every live twin of the session goes
// down. stopMany stops a whole selection, one request each, one refresh after.
// Every stop button shares this busy and error story, so a request-shape
// change lands in one place.
export function useStop(): {
  // overlapping calls are dropped while one is in flight
  stop: (sessionId: string, pid?: number) => Promise<void>
  // stopMany stops each id independently; refusals land in failed
  stopMany: (ids: readonly string[]) => Promise<{ failed: unknown[] }>
  stoppingId: string | null // target of the stop in flight, if any
  error: string
} {
  const { refreshSessions } = useSwarm()
  const [stoppingId, setStoppingId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const flight = useInFlight()

  const stop = useCallback(
    async (sessionId: string, pid?: number): Promise<void> => {
      if (!flight.enter()) return
      setStoppingId(sessionId)
      setError('')
      try {
        await sessionAPI.stop(sessionId, pid)
        void refreshSessions() // rows re-badge now, not on the next poll
      } catch (err) {
        setError(describeError(err, 'Stop failed.'))
      } finally {
        flight.leave()
        setStoppingId(null)
      }
    },
    [flight, refreshSessions],
  )

  const stopMany = useCallback(
    async (ids: readonly string[]): Promise<{ failed: unknown[] }> => {
      if (!flight.enter()) return { failed: [] }
      setStoppingId(ids[0] ?? null)
      setError('')
      const failed: unknown[] = []
      await Promise.allSettled(
        ids.map(async (id) => {
          try {
            await sessionAPI.stop(id)
          } catch (err) {
            failed.push(err)
          }
        }),
      )
      void refreshSessions()
      // the bulk refusal keeps its own copy, a single stop reads 'Stop failed.'
      if (failed.length > 0) {
        setError(describeError(failed[0], 'Stopping the sessions failed.'))
      }
      flight.leave()
      setStoppingId(null)
      return { failed }
    },
    [flight, refreshSessions],
  )

  return { stop, stopMany, stoppingId, error }
}
