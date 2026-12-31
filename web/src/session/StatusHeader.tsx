import type * as React from 'react'

import type { CtlState } from '../api/types'
import { sessionBusy } from '../state/eventApplier'
import { headerBadgeOf } from '../workspace/attention'
import { useWorkspace } from '../providers/workspace'
import { ModeMenu } from '../ui/ModeMenu'
import { ModelMenu } from '../ui/ModelMenu'
import { GroupChip } from './GroupChip'
import { shortID } from './names'
import { useSessionLabel } from './useSessionLabel'
import { AgentSettingsMenu } from './AgentSettingsMenu'
import { StatusBadge } from './StatusBadge'
import { OneshotBadge } from './OneshotBadge'
import { ToolsPanel } from './ToolsPanel'

// StatusHeader is the slim chrome above the transcript: identity (the shared
// listing label beside the short session id), the shared status badge and
// action buttons. Everything that reads at a glance (segments, context,
// queue, activity) lives in the status bar under the transcript. A running
// turn stops from the composer's Stop button, sessions exit from the
// sessions tab, so this header never tears one down. The settings menu here
// carries this session's agent settings.
export function StatusHeader({
  sessionId,
  snap,
  onToast,
  onModeApplied,
  children,
}: {
  sessionId: string
  snap: CtlState
  onToast: (text: string, level?: 'info' | 'error') => void
  // The mode menu's reply-driven chip update, the session store dispatch.
  onModeApplied?: (mode: string) => void
  children?: React.ReactNode
}) {
  const working = sessionBusy(snap)
  // the badge reads the same derivation as the mobile header and the
  // switcher rows: needs-input outranks a turn still running behind it
  const { itemFor } = useWorkspace()
  // identity reads the swarm listing like the rail does, so a rename lands
  // with its refresh, and the short id rides beside any real label
  const label = useSessionLabel(sessionId)
  const short = shortID(sessionId)
  // a one-shot serves steering and its stop: the model chip reads out, the
  // rest of these controls have no verb to act on
  const oneshot = snap.oneshot === true

  return (
    <div className="session-header">
      <h1 className="page-title">
        {label}
        {label !== short && <span className="muted mono header-session-id">{short}</span>}
      </h1>
      <StatusBadge status={headerBadgeOf(working, itemFor(sessionId))} />
      {/* the shape rides beside the kind badge */}
      {oneshot && <OneshotBadge />}
      {/* the model reads out, switching refuses on a one-shot */}
      {oneshot && (
        <span className="badge accent model-chip" title="Model">
          {snap.model.short || snap.model.key || 'model'}
        </span>
      )}
      <GroupChip sessionId={sessionId} />
      {!oneshot && (
        <>
          <ModeMenu
            sessionId={sessionId}
            mode={snap.permission}
            onToast={onToast}
            onApplied={onModeApplied}
          />
          <ToolsPanel sessionId={sessionId} snap={snap} onToast={onToast} />
          <ModelMenu sessionId={sessionId} snap={snap} onToast={onToast} />
        </>
      )}
      {children}
      {!oneshot && <AgentSettingsMenu sessionId={sessionId} />}
    </div>
  )
}
