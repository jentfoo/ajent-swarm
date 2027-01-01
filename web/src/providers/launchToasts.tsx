import { useCallback, useEffect } from 'react'
import type { ReactElement, ReactNode } from 'react'

import { describeError } from '../api/errors'
import { announceAutoGroup } from '../hooks/reportLaunchGroup'
import { useLatest } from '../hooks/primitives/useLatest'
import { installLaunchToastDrain } from '../state/launchToasts'
import type { LaunchToastRequest } from '../state/launchToasts'
import { useToasts } from '../ui/useToasts'
import { LaunchToasts } from '../ui/Toasts'
import { useAuth } from './auth'
import { useSwarm } from './swarm'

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
  const pushRef = useLatest(push)
  useEffect(() => installLaunchToastDrain((req) => pushRef.current(req)), [pushRef])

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
