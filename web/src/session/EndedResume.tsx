import { useEffect } from 'react'

import { useResume } from '../hooks/useResume'

// EndedResume offers the shared resume path beside the ended banner's text,
// with refusals landing in this surface's toast stack. Without a recorded
// workspace there is nowhere to relaunch, so the hint says so instead of
// hiding the control.
export function EndedResume({
  sessionId,
  workspace,
  model,
  commandPrefix,
  onToast,
}: {
  sessionId: string
  workspace: string
  model?: string
  commandPrefix?: string
  onToast: (text: string, level?: 'info' | 'error') => void
}) {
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
