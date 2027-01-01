import { useState } from 'react'
import { useParams } from 'react-router'

import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { useSessionLabel } from '../hooks/useSessionLabel'
import { SeatBadge } from './SeatBadge'
import { StatusHeader } from './StatusHeader'
import { SessionBody } from './SessionBody'
import { RewindDialog } from './RewindDialog'
import { useQueuedRecall } from './useQueuedRecall'
import { useSessionCompose } from './useSessionCompose'

// SessionView is the single-session experience: slim status header with
// controls, and the shared SessionBody under it (virtualized transcript over
// reconciled state, dialog dock above a queue-aware composer, bottom status
// bar). The workspace modes host it by sessionId, the /s/:sessionId route
// keeps a standalone focused view for deep links. focused marks the surface
// that holds keyboard focus: dialogs take the caret there (head card, on
// mount), render inert in background panes, and its stream answers Escape
// with an interrupt, twice, while idle, with the rewind picker.
//
// The content keys on sessionId, so every host presents a swap as a remount:
// that session's own draft restores from the store while sheets, menus, toasts
// and scroll reset instead of bleeding across sessions.
export default function SessionView({
  sessionId: hostedId,
  focused = true,
}: {
  sessionId?: string
  focused?: boolean
}) {
  const params = useParams()
  const sessionId = hostedId ?? params.sessionId ?? ''
  // the standalone route owns the tab title, workspace panes ride their
  // workspace's own "Focused workspace" / "Tile workspace"
  useDocumentTitle(useSessionLabel(sessionId), { enabled: hostedId === undefined })
  return <SessionSurface key={sessionId} sessionId={sessionId} focused={focused} />
}

// SessionSurface is one session's mounted presentation, the key above makes a
// session swap a remount, so local state never outlives its session.
function SessionSurface({ sessionId, focused }: { sessionId: string; focused: boolean }) {
  const compose = useSessionCompose(sessionId)
  const [showRewind, setShowRewind] = useState(false)

  const snap = compose.channel.state.snapshot
  // the wire's queuedRows is optional, chips and the recall gate share one read
  const queuedRows = snap.queuedRows ?? []

  // Alt+ArrowUp recalls the newest queued prompt into the composer. An empty
  // queue leaves the press unclaimed, so tile mode's pane resize and every
  // other binding keep the key.
  useQueuedRecall({
    onRecall: () => void compose.recallToEdit(),
    canRecall: !compose.composerDisabled && queuedRows.length > 0,
    enabled: focused,
  })

  return (
    <div className="session-screen">
      <SessionBody
        compose={compose}
        sessionId={sessionId}
        autoFocusDialogs={focused}
        interruptEnabled={focused}
        onRewindGesture={() => setShowRewind(true)}
        header={
          <StatusHeader
            sessionId={sessionId}
            snap={snap}
            onModeApplied={(mode) => compose.channel.dispatch({ type: 'modeApplied', mode })}
          >
            <SeatBadge sessionId={sessionId} seat={snap.seat} />
            {!compose.oneshot && (
              <button type="button" onClick={() => setShowRewind(true)}>
                Rewind
              </button>
            )}
          </StatusHeader>
        }
        resume={compose.resume}
        rewindChrome={
          showRewind ? (
            <RewindDialog
              sessionId={sessionId}
              onClose={() => setShowRewind(false)}
              onPrefill={compose.placedAbove} // a rewound prompt lands above the draft to edit
            />
          ) : undefined
        }
      />
    </div>
  )
}
