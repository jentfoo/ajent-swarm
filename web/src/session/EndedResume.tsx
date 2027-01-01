import { useEffect } from 'react'

import { useResume } from '../hooks/useResume'
import { useToastFn } from '../ui/toastContext'

// EndedResume offers the shared resume path beside the ended banner's text,
// with refusals landing in this surface's toast stack. Without a recorded
// workspace there is nowhere to relaunch, so the hint says so instead of
// hiding the control.
export function EndedResume({
  sessionId,
  workspace,
  model,
  commandPrefix,
}: {
  sessionId: string
  workspace: string
  model?: string
  commandPrefix?: string
}) {
  const onToast = useToastFn()
  const { resume, resumingId, error } = useResume()

  // useResume owns the failure text, the toast stack surfaces it here
  useEffect(() => {
    if (error !== '') onToast(error, 'error')
  }, [error, onToast])

  if (workspace === '') {
    return <span className="muted">No recorded workspace, so this session cannot be resumed.</span>
  }

  return (
    <button
      type="button"
      className="primary"
      disabled={resumingId !== null}
      onClick={() => void resume(workspace, sessionId, { model, commandPrefix })}
    >
      {resumingId !== null ? 'Resuming…' : 'Resume'}
    </button>
  )
}
