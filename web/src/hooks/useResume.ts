import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'

import { describeError, launchPendingCopy } from '../api/errors'
import { fleet } from '../api/endpoints'
import type { LaunchRequest, SavedSession } from '../api/types'
import { useAuth } from '../providers/auth'
import { reportLaunchGroup } from './reportLaunchGroup'

// The refusal copy for a recording newer than the running ajent reads.
const blockedResumeCopy = 'Recorded in a newer format, so this session cannot be resumed.'

// blockedResumeReason explains a refused resume, empty when one may proceed.
// Surfaces render it in place of the action, and resume() refuses the same way.
export function blockedResumeReason(row: Pick<SavedSession, 'blocked'>): string {
  return row.blocked ? blockedResumeCopy : ''
}

// blockedTarget reads the saved listing for a target the caller could not
// vouch for, so a newer-format recording refuses with its reason instead of
// a late launch error. An unreadable listing defers to the launch's pre-check.
async function blockedTarget(target: string): Promise<boolean> {
  try {
    const rows = await fleet.saved()
    return rows.find((r) => r.id === target || r.target === target)?.blocked === true
  } catch {
    return false
  }
}

// ResumeOptions are the launch options a manual resume passes back, so the
// relaunched session runs the way it was launched. Ajent restores the model
// and tools from the transcript, the command prefix only swarm knows.
export interface ResumeOptions {
  model?: string
  commandPrefix?: string
  blocked?: boolean // recorded in a newer format the running ajent cannot resume
}

// useResume is the one resume path for an ended session: launch headless
// --resume under its recorded workspace, then navigate to the new instance or
// hand it to onResumed when a screen reacts itself. Every resume button shares
// this busy and error story, so a request-shape change lands in one place.
export function useResume(onResumed?: (sessionId: string) => void | Promise<void>): {
  // overlapping calls are dropped while one is in flight
  resume: (workspace: string, target: string, options?: ResumeOptions) => Promise<void>
  resumingId: string | null // target of the resume in flight, if any
  error: string
} {
  const navigate = useNavigate()
  const { home } = useAuth()
  const [resumingId, setResumingId] = useState<string | null>(null)
  const [error, setError] = useState('')
  // onResumed rides a ref so resume stays stable across renders
  const onResumedRef = useRef(onResumed)
  useEffect(() => {
    onResumedRef.current = onResumed
  })
  // home rides a ref beside it, for the same stability
  const homeRef = useRef(home)
  useEffect(() => {
    homeRef.current = home
  })
  // mirrors resumingId synchronously, so an overlapping click cannot start a
  // second launch behind a button that has not re-rendered disabled yet
  const inflightRef = useRef(false)

  const resume = useCallback(
    async (workspace: string, target: string, options?: ResumeOptions): Promise<void> => {
      // the shared blocked rule: refuse before launch, never a late refusal
      if (options?.blocked === true) {
        setError(blockedResumeCopy)
        return
      }
      if (inflightRef.current) return
      inflightRef.current = true
      setResumingId(target)
      setError('')
      try {
        if (options?.blocked === undefined && (await blockedTarget(target))) {
          setError(blockedResumeCopy)
          return
        }
        // blocked is the refusal flag, never a launch field: the request keeps
        // the strict launch shape
        const { model, commandPrefix } = options ?? {}
        const req: LaunchRequest = { workspace, mode: 'resume', target, model, commandPrefix }
        const res = await fleet.launch(req)
        // a still-starting child carries no session id, so neither the
        // callback nor the navigation has anywhere to go
        if (res.pending) {
          setError(launchPendingCopy)
          return
        }
        reportLaunchGroup(res, homeRef.current)
        if (onResumedRef.current !== undefined) await onResumedRef.current(res.sessionId)
        else navigate(`/s/${encodeURIComponent(res.sessionId)}`)
      } catch (err) {
        setError(describeError(err, 'Resume failed.'))
      } finally {
        inflightRef.current = false
        setResumingId(null)
      }
    },
    [navigate],
  )

  return { resume, resumingId, error }
}
