import { useCallback, useState } from 'react'

import type { SavedSession } from '../api/types'
import type { LaunchTarget } from '../ui/LaunchFormFields'
import { blockedResumeReason } from './useResume'

// useLaunchTarget resolves the launch target field: an empty target launches
// new, a saved-session id resumes it, anything else is a create-or-resume
// session name. A newer-format recording names its refusal and stands the
// launch down. Match is id-only: a named row carries id != target, so a name
// always creates a fresh session rather than resuming by target.
export function useLaunchTarget(saved: readonly SavedSession[]) {
  const [target, setTarget] = useState('')
  const trimmed = target.trim()
  const savedHit = trimmed === '' ? undefined : saved.find((row) => row.id === trimmed)
  const refusal = savedHit === undefined ? '' : blockedResumeReason(savedHit)
  const launchTarget = useCallback((): LaunchTarget => {
    if (trimmed === '') return { mode: 'new' }
    if (savedHit !== undefined) return { mode: 'resume', target: savedHit.target }
    return { mode: 'session', target: trimmed }
  }, [trimmed, savedHit])
  return { target, setTarget, trimmed, refusal, launchTarget }
}
