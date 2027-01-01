import { useCallback } from 'react'
import type { ReactElement } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { describeError } from '../api/errors'
import { fleet as fleetAPI } from '../api/endpoints'
import type { SavedSession } from '../api/types'
import { TranscriptPreview } from '../jobs/TranscriptPreview'
import { useCanGoBack } from '../hooks/useCanGoBack'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { useSavedSessions } from '../hooks/useLaunchFacts'
import { OneshotBadge } from '../session/OneshotBadge'
import { SessionResumeButton } from '../session/SessionResumeButton'
import { shortID } from '../lib/format'
import { useSessionLabel } from '../hooks/useSessionLabel'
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

// ResumeButton relaunches the recording through the shared resume button. The
// mount-time row comes from the shared launch-facts listing, so a blocked
// recording or a missing workspace arms the refusal before any tap. The click
// still reads a fresh row, so facts that moved after mount apply and the
// shared blocked rule holds even then.
function ResumeButton({ sessionId }: { sessionId: string }): ReactElement {
  const { saved } = useSavedSessions()
  const savedRow = findSaved(saved, sessionId)

  // the fresh read the click runs: the row it lands carries the launch
  // facts, a row without a workspace refuses, the shared resume path owns
  // the rest
  const onBeforeResume = useCallback(async (): Promise<SavedSession | string | undefined> => {
    try {
      const row = findSaved(await fleetAPI.saved(), sessionId)
      if (row !== undefined && !row.workspace) return noWorkspaceHint
      return row
    } catch (err) {
      return describeError(err, 'Resume failed.')
    }
  }, [sessionId])

  return (
    <SessionResumeButton
      sessionId={sessionId}
      target={savedRow?.target}
      workspace={savedRow?.workspace}
      model={savedRow?.model}
      commandPrefix={savedRow?.commandPrefix}
      blocked={savedRow?.blocked}
      refusal={savedRow !== undefined && !savedRow.workspace ? noWorkspaceHint : undefined}
      onBeforeResume={onBeforeResume}
      testId="resume-ended"
    />
  )
}
