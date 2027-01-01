import { useCallback } from 'react'

import { useInFlight } from '../hooks/primitives/useInFlight'
import { useLatest } from '../hooks/primitives/useLatest'

import { describeError } from '../api/errors'
import { sessions as sessionAPI } from '../api/endpoints'
import { useGlobalKey } from '../ui/useGlobalKey'
import { useToastFn } from '../ui/toastContext'

export interface UseInterruptStreamOptions {
  sessionId: string
  busy: boolean // a turn is streaming; Escape only acts while one is
  // enabled marks the surface the viewer is on: background tile panes and
  // overlays covering the session leave Escape alone
  enabled?: boolean
}

// useInterruptStream binds Escape on a session's viewing surface to
// interrupting its running turn, and hands the same guarded fire to explicit
// stop buttons. Claims below win first: an open overlay layer keeps Escape
// for itself, a prior preventDefault (the composer hiding its @-menu) stands,
// and an unanswered request swallows repeat presses. Returns the guarded
// fire plus whether one request is on the wire.
export function useInterruptStream({
  sessionId,
  busy,
  enabled = true,
}: UseInterruptStreamOptions): { interrupt: () => void; inFlight: boolean } {
  const onToast = useToastFn()
  // the synchronous flag inside drops repeat presses that land before the
  // state update commits
  const flight = useInFlight()
  // the key listener binds once, every decision below reads this mirror
  const ref = useLatest({ sessionId, busy, onToast, enabled })

  // fire posts the interrupt, the flight is already claimed
  const fire = useCallback(() => {
    const cur = ref.current
    void sessionAPI
      .interrupt(cur.sessionId)
      .catch((err: unknown) => {
        cur.onToast(describeError(err, 'Interrupt failed.'), 'error')
      })
      .finally(() => {
        flight.leave()
      })
  }, [flight, ref])

  const interrupt = useCallback(() => {
    if (!ref.current.busy || !flight.enter()) return
    fire()
  }, [flight, fire, ref])

  useGlobalKey({
    ignoreEditable: true,
    enabled,
    match: (ev) => ev.key === 'Escape' && ref.current.busy,
    // the flight claims synchronously, before the press: a swallowed repeat
    // press never reads as claimed
    claim: false,
    onFire: (ev) => {
      if (!flight.enter()) return
      ev.preventDefault() // claims the press: the workspace's Escape stands down
      fire()
    },
  })

  return { interrupt, inFlight: flight.busy }
}
