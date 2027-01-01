import { useState } from 'react'
import type { SavedSession, SessionStatus } from '../api/types'
import { blockedResumeReason, useResume } from '../hooks/useResume'
import { useInFlight } from '../hooks/primitives/useInFlight'

// SessionResumeButton relaunches an exited swarm child by its session id
// through the shared resume path, the same headless `--resume id` launch
// uses. The launch facts ride in as props: a roster `status` fills the gaps,
// a saved listing's row names them outright. `onBeforeResume` is the host's
// pre-flight run at click time: a returned refusal (a non-empty string)
// stands the resume down with its copy inline, a returned row carries the
// fresh launch facts the click uses, undefined proceeds with the props.
// `refusal` arms the same story before any tap. A host whose row cannot
// resume at all hides the button itself. `busyLabel` renames the in-flight
// text for surfaces whose copy differs.
export function SessionResumeButton({
  status,
  sessionId,
  target,
  workspace,
  model,
  commandPrefix,
  blocked,
  refusal,
  onBeforeResume,
  busyLabel,
  testId,
}: {
  status?: SessionStatus
  sessionId: string
  // the launch target the wire carries, the route's own session id by default
  target?: string
  workspace?: string
  model?: string
  commandPrefix?: string
  blocked?: boolean
  // a why-not known before any tap, shown in place of the action
  refusal?: string
  onBeforeResume?:
    (() => Promise<SavedSession | string | undefined> | string | undefined) | undefined
  busyLabel?: string
  testId?: string
}) {
  const { resume, resumingId, error } = useResume()
  const flight = useInFlight()
  // a pre-flight refusal rides its own state, so a fresh read after mount can
  // still stand the resume down
  const [preFlight, setPreFlight] = useState('')

  const ws = workspace ?? status?.workspace
  const why = refusal !== undefined ? refusal : blockedResumeReason({ blocked: blocked === true })

  const launch = async () => {
    // the pre-flight reads can be slow; a double tap must not fire two
    if (!flight.enter()) return
    try {
      setPreFlight('')
      const pre = onBeforeResume === undefined ? undefined : await onBeforeResume()
      if (typeof pre === 'string') {
        setPreFlight(pre)
        return
      }
      // the fresh row wins when the host read one, the props stand in otherwise
      const row = pre
      const launchWorkspace = row?.workspace ?? ws
      if (launchWorkspace === undefined) return // resume needs the working directory back
      await resume(launchWorkspace, row?.target ?? target ?? sessionId, {
        model: row?.model ?? model ?? status?.model,
        commandPrefix: row?.commandPrefix ?? commandPrefix ?? status?.commandPrefix,
        blocked: row?.blocked ?? blocked,
      })
    } finally {
      flight.leave()
    }
  }

  return (
    <>
      <button
        type="button"
        className="primary"
        disabled={resumingId !== null || flight.busy || why !== ''}
        onClick={() => void launch()}
        data-testid={testId}
      >
        {resumingId !== null && busyLabel !== undefined ? busyLabel : 'Resume'}
      </button>
      {(why || preFlight || error) && (
        <span className="error-text">{why || preFlight || error}</span>
      )}
    </>
  )
}
