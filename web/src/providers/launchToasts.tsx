import { useCallback, useEffect, useRef } from 'react'
import type { ReactElement, ReactNode } from 'react'

import { describeError } from '../api/errors'
import { announceAutoGroup } from '../hooks/reportLaunchGroup'
import { useToasts } from '../hooks/useToasts'
import { LaunchToasts } from '../hooks/Toasts'
import { useAuth } from './auth'
import { useSwarm } from './swarm'

// LaunchToastResult is what one action reports back: whether the listings
// need a refresh once it lands.
export interface LaunchToastResult {
  refresh?: boolean
}

export interface LaunchToastAction {
  label: string
  run: () => Promise<LaunchToastResult | void> | void
}

export interface LaunchToastRequest {
  text: string
  action?: LaunchToastAction
}

// Launch grouping announces from the launch path, which may navigate away
// before the toast can mount. A module queue hands the request to the one
// provider above the routes, so the toast survives the screen swap.
let pending: LaunchToastRequest[] = []
let drain: ((req: LaunchToastRequest) => void) | null = null

// notifyLaunchToast queues one launch announcement for the provider.
export function notifyLaunchToast(req: LaunchToastRequest): void {
  if (drain !== null) drain(req)
  else pending.push(req)
}

// LaunchToastProvider owns the top-center announcement stack for automatic
// grouping. It wraps each action so a successful undo dismisses its own row,
// and a refusal reports through the same stack instead of disappearing with
// the screen that raised it.
export function LaunchToastProvider({ children }: { children: ReactNode }): ReactElement {
  const { toasts, pushToast, dismissToast, pauseToast, resumeToast } = useToasts()
  const { stream, refreshSessions, refreshAttention } = useSwarm()
  const { home } = useAuth()

  const push = useCallback(
    (req: LaunchToastRequest) => {
      const action = req.action
      pushToast(
        req.text,
        'info',
        action === undefined
          ? undefined
          : {
              label: action.label,
              onClick: async (id) => {
                try {
                  const result = await action.run()
                  dismissToast(id)
                  if (result?.refresh === true) {
                    await Promise.all([refreshSessions(), refreshAttention()])
                  }
                } catch (err) {
                  pushToast(describeError(err, 'Action failed.'), 'error')
                }
              },
            },
      )
    },
    [dismissToast, pushToast, refreshAttention, refreshSessions],
  )

  // Adopted externals announce through a broadcast frame: no launch response
  // exists for a session swarm did not start, and every open browser hears it.
  useEffect(
    () =>
      stream.onNotice((frame) => {
        if (
          frame.type !== 'notice' ||
          frame.kind !== 'group' ||
          frame.group === undefined ||
          frame.sessionId === undefined
        ) {
          return
        }
        announceAutoGroup(frame.sessionId, frame.workspace ?? '', frame.group, home)
      }),
    [stream, home],
  )

  // the drain reads the latest push through a ref, so the effect that installs
  // it runs once and the queue empties on the first mount
  const pushRef = useRef(push)
  useEffect(() => {
    pushRef.current = push
  }, [push])
  useEffect(() => {
    drain = (req) => pushRef.current(req)
    const queued = pending
    pending = []
    for (const req of queued) drain(req)
    return () => {
      drain = null
    }
  }, [])

  return (
    <>
      {children}
      <LaunchToasts
        toasts={toasts}
        onDismiss={dismissToast}
        onPause={pauseToast}
        onResume={resumeToast}
      />
    </>
  )
}
