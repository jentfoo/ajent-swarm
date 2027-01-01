import { useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { attendBadgeLabels, attendBadgePath, headerBadgeOf } from '../state/attention'
import { readRoute, settingsRoute } from './switcher'
import { SeatBadge } from '../session/SeatBadge'
import { StatusBadge } from '../session/StatusBadge'
import { OneshotBadge } from '../session/OneshotBadge'
import { isTransientPhase } from '../session/phases'
import { SessionBody } from '../session/SessionBody'
import { useSessionCompose } from '../session/useSessionCompose'
import { useSessionActions } from '../session/sessionActions'
import { useSessionLabel } from '../hooks/useSessionLabel'
import { GroupChip } from '../session/GroupChip'
import { useCanGoBack } from '../hooks/useCanGoBack'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { writeClipboard } from '../session/writeClipboard'
import { ModelMenu } from '../ui/ModelMenu'
import { ModeMenu } from '../ui/ModeMenu'
import { ChevronLeftIcon, MoreHorizontalIcon } from '../ui/icons'
import { OverlayMenu } from '../ui/OverlayMenu'
import { useAttention, useDrafts } from '../providers/workspace'
import { ChainPickerScreen } from './ChainScreens'
import { RenameEditorModal } from '../session/RenameControl'
import { RewindSheet } from './RewindSheet'
import { SettingsScreen } from './SettingsScreen'
import { ToolsScreen } from './ToolsScreen'

// MobileSessionScreen drives one session on a phone. The component tree stays
// shared with desktop (SessionBody: transcript, notices, dialogs, queue chips,
// composer, status bar), only the chrome forks: this screen is immersive, the
// shell's top bar stands down, so its sticky one-line header owns the top safe
// area and carries the back control, the session label, the shared status
// badge, the model chip, mode menu and attention badge, with rewind, tools and
// both settings screens collapsed behind one menu button. The working turn's
// Stop rides beside Send, and dialogs stack as full-width cards above the
// composer, standing in for it and the status bar while one waits.
//
// The content keys on sessionId, so the route reusing this screen for another
// session presents it as a remount: that session's own draft restores from the
// store while open sheets, menus and toasts reset instead of bleeding across
// sessions.
export default function MobileSessionScreen(): ReactElement {
  const { sessionId = '' } = useParams()
  return <MobileSessionSurface key={sessionId} sessionId={sessionId} />
}

// MobileSessionSurface is one session's mounted presentation, the key above
// makes a session swap a remount, so local state never outlives its session.
function MobileSessionSurface({ sessionId }: { sessionId: string }): ReactElement {
  const navigate = useNavigate()
  const { itemFor, needs, needsInputCount } = useAttention()
  const { setQueueDraft, setChainDraft } = useDrafts()

  const compose = useSessionCompose(sessionId)
  // the pushed layers are mutually exclusive, one state names the open one
  const [layer, setLayer] = useState<'tools' | 'rewind' | 'settings' | 'chain' | 'rename' | null>(
    null,
  )

  const { channel, ended, working, oneshot, pushToast } = compose
  const snap = channel.state.snapshot
  const phase = channel.phase
  // the switcher's own label chain, so a rename follows the user into the view
  const label = useSessionLabel(sessionId)
  useDocumentTitle(label)

  const canGoBack = useCanGoBack()

  return (
    <div className="session-screen mobile-session">
      <SessionBody
        compose={compose}
        sessionId={sessionId}
        header={
          <header className="mobile-session-header">
            {canGoBack ? (
              <button
                type="button"
                className="back-link"
                aria-label="Back to launcher"
                onClick={() => navigate(-1)}
              >
                <ChevronLeftIcon />
              </button>
            ) : (
              <Link to="/" aria-label="Back to launcher" className="back-link">
                <ChevronLeftIcon />
              </Link>
            )}
            <span className="session-title">{label}</span>
            {/* the same badge desktop's header renders, off the same derivation */}
            <StatusBadge status={headerBadgeOf(working, itemFor(sessionId))} />
            {/* the glyph alone fits the one-line header */}
            {oneshot && <OneshotBadge compact />}
            {/* the model reads out, switching refuses on a one-shot */}
            {oneshot && (
              <span className="badge accent model-chip" title="Model">
                {snap.model.short || snap.model.key || 'model'}
              </span>
            )}
            <GroupChip sessionId={sessionId} />
            {!oneshot && (
              <>
                <ModelMenu sessionId={sessionId} snap={snap} />
                <ModeMenu
                  sessionId={sessionId}
                  mode={snap.permission}
                  onApplied={(mode) => channel.dispatch({ type: 'modeApplied', mode })}
                />
              </>
            )}
            {/* the ended story outranks a transient phase, like the banner below */}
            {!ended.show && isTransientPhase(phase) && (
              <span className={`badge ${phase === 'resyncing' ? 'warn' : ''}`}>{phase}</span>
            )}
            <SeatBadge sessionId={sessionId} seat={snap.seat} compact />
            {/* the shell top bar's badge, same derivation, placed ahead of the
                menu trigger so the navigation controls keep their space */}
            {needsInputCount > 0 && (
              <Link
                to={attendBadgePath(needs) ?? '/'}
                className="attend-badge"
                {...attendBadgeLabels(needsInputCount)}
              >
                {needsInputCount}
              </Link>
            )}
            <HeaderMenu
              sessionId={sessionId}
              steering={oneshot}
              onCopyId={() => {
                void writeClipboard(sessionId).then(
                  () => pushToast('Session id copied'),
                  () => pushToast('Copy failed.', 'error'),
                )
              }}
              onOpenLayer={setLayer}
              onGlobalSettings={() => navigate(settingsRoute)}
            />
          </header>
        }
        resume={compose.resume}
        endedTrailing={<Link to={readRoute(sessionId)}>Read the transcript</Link>}
        layers={
          <>
            <ToolsScreen
              sessionId={sessionId}
              snap={snap}
              open={layer === 'tools'}
              onClose={() => setLayer(null)}
            />
            <SettingsScreen
              sessionId={sessionId}
              open={layer === 'settings'}
              onClose={() => setLayer(null)}
            />
            <RewindSheet
              sessionId={sessionId}
              open={layer === 'rewind'}
              onClose={() => setLayer(null)}
              // a rewound prompt lands above the draft to edit, announced like
              // every other prefill that merges above existing text
              onPrefill={compose.placedAbove}
            />

            {/* the chain target picker pushes like the launcher's, picking one
                lands the shared draft and the editor screen takes over */}
            {layer === 'chain' && (
              <ChainPickerScreen
                parentId={sessionId}
                onClose={() => setLayer(null)}
                onPick={(childId) => {
                  setLayer(null)
                  setChainDraft({ parentId: sessionId, childId })
                }}
                onQueueNew={() => {
                  setLayer(null)
                  setQueueDraft({ parentId: sessionId })
                }}
              />
            )}
            {/* the rename editor rides its own history layer, the same
                stored-title edit the launcher rows open */}
            {layer === 'rename' && (
              <RenameEditorModal
                sessionId={sessionId}
                initial={label}
                historyLayer
                onDone={() => setLayer(null)}
              />
            )}
          </>
        }
        placeholder={(count) => (
          // desktop keeps its composer visible but disabled behind a dialog. A
          // phone hands that room to the answer cards instead, the draft
          // waiting in the store for the remount once the dialog settles
          <p className="composer-placeholder muted">
            {count > 1 ? `Answer the ${count} dialogs above` : 'Answer the dialog above'}
          </p>
        )}
        touch
        pullDownToLatest
      />
    </div>
  )
}

// HeaderMenu collapses the header's secondary actions behind one entry point:
// pin, the chain entries, group, rename and copy id sit beside rewind, tools
// and agent settings, the global settings screen is a route, so the sticky row
// keeps a single line while every target keeps its touch floor. A one-shot
// steers and serves none of rewind, tools, agent settings or the chain
// entries, an ended run keeps only the session-wide verbs. The menu carries
// the trigger's own name, a popup never inherits it.
function HeaderMenu({
  sessionId,
  steering = false,
  onCopyId,
  onOpenLayer,
  onGlobalSettings,
}: {
  sessionId: string
  steering?: boolean
  onCopyId: () => void
  onOpenLayer: (layer: 'tools' | 'rewind' | 'settings' | 'chain' | 'rename') => void
  onGlobalSettings: () => void
}): ReactElement {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  // the shared action set owns the pin/chain/group/rename gates, the header
  // adds its own extras beneath
  const actions = useSessionActions(sessionId, {
    steering,
    onChainAfter: () => onOpenLayer('chain'),
    onRename: () => onOpenLayer('rename'),
  })

  const item = (label: string, run: () => void): ReactElement => (
    <button
      key={label}
      type="button"
      role="menuitem"
      onClick={() => {
        setOpen(false)
        run()
      }}
    >
      {label}
    </button>
  )

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="header-menu-trigger icon-btn"
        aria-label="Session actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <MoreHorizontalIcon />
      </button>
      {open && (
        <OverlayMenu anchorRef={triggerRef} label="Session actions" onClose={() => setOpen(false)}>
          {item(actions.pin.label, actions.pin.run)}
          {actions.chainNew !== undefined && item(actions.chainNew.label, actions.chainNew.run)}
          {actions.chainAfter !== undefined &&
            item(actions.chainAfter.label, () => onOpenLayer('chain'))}
          {item(actions.group.label, actions.group.run)}
          {actions.rename !== undefined && item(actions.rename.label, () => onOpenLayer('rename'))}
          {item('Copy session id', onCopyId)}
          {!steering && item('Rewind', () => onOpenLayer('rewind'))}
          {!steering && item('Tools', () => onOpenLayer('tools'))}
          {!steering && item('Agent settings', () => onOpenLayer('settings'))}
          {item('Global settings', onGlobalSettings)}
        </OverlayMenu>
      )}
    </>
  )
}
