import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { describeError } from '../api/errors'
import { fleet as fleetAPI } from '../api/endpoints'
import type { SavedSession } from '../api/types'
import { TranscriptPreview } from '../jobs/TranscriptPreview'
import { useCanGoBack } from '../hooks/useCanGoBack'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { blockedResumeReason, useResume } from '../hooks/useResume'
import { OneshotBadge } from '../session/OneshotBadge'
import { shortID } from '../session/names'
import { useSessionLabel } from '../session/useSessionLabel'
import { useSwarm } from '../providers/swarm'

// EndedSessionScreen is an ended session's read-only transcript with a Resume
// button that launches headless `--resume target`. The recording rides the
// saved-entries endpoint, so it works however long ago the run finished.
// Recordings the running ajent cannot resume show why instead of the action.
export default function EndedSessionScreen(): ReactElement {
  const { sessionId = '' } = useParams()
  const navigate = useNavigate()

  // the roster's label once known, otherwise the screen's own name instead of
  // an opaque short id in the browser chrome
  const label = useSessionLabel(sessionId)
  useDocumentTitle(label === shortID(sessionId) ? 'Ended session' : label)
  // the roster keeps the one-shot fact on ended rows
  const { sessions } = useSwarm()
  const oneshot = sessions.some((s) => s.sessionId === sessionId && s.oneshot === true)

  const canGoBack = useCanGoBack()

  return (
    <div className="ended-screen">
      <header className="pushed-header">
        {canGoBack ? (
          <button type="button" onClick={() => navigate(-1)}>
            ← Back
          </button>
        ) : (
          <Link to="/">← Back</Link>
        )}
        <h2>Ended session</h2>
        {oneshot && <OneshotBadge />}
        {/* keyed so a swap remounts with its own saved-row lookup */}
        <ResumeButton key={sessionId} sessionId={sessionId} />
      </header>
      <TranscriptPreview sessionId={sessionId} />
    </div>
  )
}

// noWorkspaceHint is the no-workspace story: this screen cannot launch, the
// home screen's launcher can.
const noWorkspaceHint = 'No recorded workspace; launch manually from the home screen.'

// findSaved matches the route's id by row id or target: a named row carries
// id != target, so either field may identify it. Mirrors MobileHome's resume
// target rule.
function findSaved(rows: SavedSession[], sessionId: string): SavedSession | undefined {
  return rows.find((r) => r.id === sessionId || r.target === sessionId)
}

// ResumeButton relaunches the recording through the shared resume path. The
// saved row is looked up on mount too, so a blocked recording or a missing
// workspace disables the button with its reason instead of refusing at click
// time; the click still reads a fresh row, so facts that moved after mount
// apply and the shared blocked rule holds even then.
function ResumeButton({ sessionId }: { sessionId: string }): ReactElement {
  const [busy, setBusy] = useState(false)
  const [lookupError, setLookupError] = useState('')
  const { resume, resumingId, error } = useResume()

  // the saved row's facts, fetched on mount so a blocked recording or a
  // missing workspace arms the button with its reason before any tap
  const [saved, setSaved] = useState<SavedSession | null>(null)
  useEffect(() => {
    let alive = true
    fleetAPI
      .saved()
      .then((rows) => {
        if (alive) setSaved(findSaved(rows, sessionId) ?? null)
      })
      .catch(() => {}) // the click's own lookup reports failures
    return () => {
      alive = false
    }
  }, [sessionId])

  // The workspace must come from somewhere: the saved listing carries it.
  const start = async () => {
    if (busy) return
    setBusy(true)
    setLookupError('')
    try {
      const row = findSaved(await fleetAPI.saved(), sessionId)
      if (!row?.workspace) {
        setLookupError(noWorkspaceHint)
        return
      }
      await resume(row.workspace, row.target, {
        model: row.model,
        commandPrefix: row.commandPrefix,
        blocked: row.blocked,
      })
    } catch (err) {
      setLookupError(describeError(err, 'Resume failed.'))
    } finally {
      setBusy(false)
    }
  }

  const starting = busy || resumingId !== null
  // the why known before any tap, from the row's own facts
  const refusal =
    saved === null ? '' : blockedResumeReason(saved) || (saved.workspace ? '' : noWorkspaceHint)

  return (
    <span className="resume-wrap">
      {(refusal || lookupError || error) && (
        <span className="error-text">{refusal || lookupError || error}</span>
      )}
      <button
        type="button"
        disabled={starting || refusal !== ''}
        onClick={() => void start()}
        data-testid="resume-ended"
      >
        {starting ? 'Resuming…' : 'Resume'}
      </button>
    </span>
  )
}
