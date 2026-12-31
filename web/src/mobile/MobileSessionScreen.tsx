import { useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { childEnded } from '../api/types'
import { sessionBusy } from '../state/eventApplier'
import {
  attendBadgeLabels,
  attendBadgePath,
  headerBadgeOf,
  submitTurnEnd,
} from '../workspace/attention'
import { ChainStrip } from '../session/ChainStrip'
import { Composer } from '../session/Composer'
import { EndedResume } from '../session/EndedResume'
import { SeatBadge } from '../session/SeatBadge'
import { Notices } from '../session/Notices'
import { StatusBadge } from '../session/StatusBadge'
import { OneshotBadge } from '../session/OneshotBadge'
import { endedBanner, isTransientPhase, PhaseBanner } from '../session/phases'
import { QueuedPrompts } from '../session/QueuedPrompts'
import { ModeMenu } from '../ui/ModeMenu'
import { StatusBar } from '../session/StatusBar'
import { TranscriptView } from '../session/TranscriptView'
import { TurnEndAnnouncement } from '../session/TurnEndAnnouncement'
import { useAgentJobs } from '../session/useAgentJobs'
import { useInterruptStream } from '../session/useInterruptStream'
import { useSessionCompose } from '../session/useSessionCompose'
import { useSessionLabel } from '../session/useSessionLabel'
import { GroupChip } from '../session/GroupChip'
import { Toasts } from '../hooks/Toasts'
import { useCanGoBack } from '../hooks/useCanGoBack'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { useSessionChannel } from '../hooks/useSessionChannel'
import { useSwarm } from '../providers/swarm'
import { writeClipboard } from '../session/writeClipboard'
import { ModelMenu } from '../ui/ModelMenu'
import { ChevronLeftIcon, MoreHorizontalIcon } from '../ui/icons'
import { OverlayMenu } from '../ui/OverlayMenu'
import { useWorkspace } from '../providers/workspace'
import { ChainPickerScreen } from './ChainScreens'
import { RenameLayer } from './SwitcherRows'
import { RewindSheet } from './RewindSheet'
import { SettingsScreen } from './SettingsScreen'
import { ToolsScreen } from './ToolsScreen'
import { DialogDock } from '../session/DialogDock'
import { dialogAnswerProps } from '../session/dialogResolve'

// MobileSessionScreen drives one session on a phone. The component tree stays
// shared with desktop (TranscriptView, notices, dialogs, queue chips, Composer,
// StatusBar), only the chrome forks: this screen is immersive, the shell's top
// bar stands down, so its sticky one-line header owns the top safe area and
// carries the back control, the session label, the shared status badge, the
// model chip, mode menu and attention badge, with rewind, tools and both
// settings screens collapsed behind one menu button. The working turn's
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
  const { state, phase, loadOlder, dispatch } = useSessionChannel(sessionId)
  const {
    acknowledgeDialog,
    acknowledgeTurn,
    itemFor,
    needs,
    needsInputCount,
    setQueueDraft,
    setChainDraft,
    setGroupDraft,
    pinnedSessionIds,
    togglePinnedSession,
  } = useWorkspace()
  const { sessions } = useSwarm()
  const snap = state.snapshot
  // the roster row keeps the exit facts an ended deep link's stream never will
  const row = sessions.find((s) => s.sessionId === sessionId)

  const {
    draft,
    setDraft,
    placedAbove,
    recall,
    recallToEdit,
    recallParked,
    dialogs,
    composerDisabled,
    disabledReason,
    toasts,
    pushToast,
    dismissToast,
    pauseToast,
    resumeToast,
  } = useSessionCompose(sessionId)
  const [showTools, setShowTools] = useState(false)
  const [showRewind, setShowRewind] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [chainPicking, setChainPicking] = useState(false)
  const [renaming, setRenaming] = useState(false)

  const working = sessionBusy(snap)
  // a one-shot steers and exits: no rewind, tools or settings controls, its
  // interrupt is the stop
  const oneshot = snap.oneshot === true
  const ended = endedBanner(phase, state.exitReason, row)
  // A live dialog holding the turn takes the composer's and the status bar's
  // room below. An ended run owes no answer, so it keeps both and its composer
  // names how the run stopped.
  const dialogWaiting = dialogs.length > 0 && !ended.show
  // sub-agent job records are pull-only: re-listed while any job is live, so
  // the chips band and poll cards carry stop controls and real statuses
  const agentJobs = useAgentJobs(sessionId, snap.activity, snap.status?.segments, pushToast)
  // Escape shares the composer Stop button's guarded fire, sheets and pushed
  // screens gate it through the shared overlay stack, so the interrupt stands
  // down behind any open layer without naming each one
  const { interrupt, inFlight: stopBusy } = useInterruptStream({
    sessionId,
    busy: working,
    onToast: pushToast,
  })
  // the switcher's own label chain, so a rename follows the user into the view
  const label = useSessionLabel(sessionId)
  useDocumentTitle(label)

  const canGoBack = useCanGoBack()

  return (
    <div className="session-screen mobile-session">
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
            <ModelMenu sessionId={sessionId} snap={snap} onToast={pushToast} />
            <ModeMenu
              sessionId={sessionId}
              mode={snap.permission}
              onToast={pushToast}
              onApplied={(mode) => dispatch({ type: 'modeApplied', mode })}
            />
          </>
        )}
        {/* the ended story outranks a transient phase, like the banner below */}
        {!ended.show && isTransientPhase(phase) && (
          <span className={`badge ${phase === 'resyncing' ? 'warn' : ''}`}>{phase}</span>
        )}
        <SeatBadge sessionId={sessionId} seat={snap.seat} compact onToast={pushToast} />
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
          steering={oneshot}
          ended={childEnded(row?.state ?? '')}
          pinned={pinnedSessionIds.includes(sessionId)}
          onPin={() => togglePinnedSession(sessionId)}
          onQueueNew={() => setQueueDraft({ parentId: sessionId })}
          onChainAfter={() => setChainPicking(true)}
          onGroup={() => setGroupDraft({ sessionId })}
          onRename={() => setRenaming(true)}
          onCopyId={() => {
            void writeClipboard(sessionId).then(
              () => pushToast('Session id copied'),
              () => pushToast('Copy failed.', 'error'),
            )
          }}
          onRewind={() => setShowRewind(true)}
          onTools={() => setShowTools(true)}
          onSettings={() => setShowSettings(true)}
          onGlobalSettings={() => navigate('/m/settings')}
        />
      </header>

      {ended.show ? (
        <div className="banner warn" role="status">
          {ended.text}{' '}
          <EndedResume
            sessionId={sessionId}
            workspace={snap.workspace || row?.workspace || ''}
            model={snap.model.key || row?.model}
            commandPrefix={row?.commandPrefix}
            onToast={pushToast}
          />{' '}
          <Link to={`/m/read/${encodeURIComponent(sessionId)}`}>Read the transcript</Link>
        </div>
      ) : (
        // the ended banner outranks a transient phase, like desktop
        <PhaseBanner phase={phase} />
      )}

      <TranscriptView
        sessionId={sessionId}
        state={state}
        loadOlder={loadOlder}
        pullDownToLatest
        agentJobs={agentJobs}
        onThinkingToggle={(open) => dispatch({ type: 'liveThinkingToggled', open })}
      />
      <TurnEndAnnouncement state={state} />

      <Notices notices={state.notices} />
      <DialogDock
        touch
        sessionId={sessionId}
        dialogs={dialogs}
        outcomes={state.resolvedElsewhere}
        ended={ended.show}
        {...dialogAnswerProps(sessionId, state.pid, dispatch, acknowledgeDialog)}
        onOutcomeDismissed={(dialogId) => dispatch({ type: 'outcomeDismissed', dialogId })}
      />
      {/* the chain strip leads: its handoff lands before anything queued */}
      <ChainStrip sessionId={sessionId} />
      <QueuedPrompts
        queuedRows={snap.queuedRows ?? []}
        parkedRows={snap.parkedRows}
        pendings={state.pendings}
        droppedRows={state.droppedRows}
        onEdit={() => void recallToEdit()}
        onEditParked={(pendingId) => void recallParked(pendingId)}
      />
      {/* desktop keeps its composer visible but disabled behind a dialog. A
          phone hands that room to the answer cards instead, the draft waiting
          in the store for the remount once the dialog settles */}
      {dialogWaiting ? (
        <p className="composer-placeholder muted">
          {dialogs.length > 1
            ? `Answer the ${dialogs.length} dialogs above`
            : 'Answer the dialog above'}
        </p>
      ) : (
        <Composer
          sessionId={sessionId}
          value={draft}
          onChange={setDraft}
          disabled={composerDisabled}
          disabledReason={disabledReason}
          onSubmit={(line, pendingId) => {
            dispatch({ type: 'pendingSubmitted', pendingId, text: line })
            // the raised review row's server turn end settles, a later turn re-raises
            acknowledgeTurn(sessionId, submitTurnEnd(itemFor(sessionId, state.pid)))
          }}
          onSubmitFailed={(pendingId) => dispatch({ type: 'pendingFailed', pendingId })}
          onQueue={(line, pendingId) =>
            dispatch({ type: 'pendingSubmitted', pendingId, text: line, parked: true })
          }
          onQueueFailed={(pendingId) => dispatch({ type: 'pendingFailed', pendingId })}
          recall={recall}
          steering={oneshot}
          stop={working ? { onClick: interrupt, busy: stopBusy } : undefined}
        />
      )}
      {!dialogWaiting && <StatusBar snap={snap} live={state.live} />}

      <ToolsScreen
        sessionId={sessionId}
        snap={snap}
        open={showTools}
        onClose={() => setShowTools(false)}
        onToast={pushToast}
      />
      <SettingsScreen
        sessionId={sessionId}
        open={showSettings}
        onClose={() => setShowSettings(false)}
      />
      <RewindSheet
        sessionId={sessionId}
        open={showRewind}
        onClose={() => setShowRewind(false)}
        // a rewound prompt lands above the draft to edit, announced like every
        // other prefill that merges above existing text
        onPrefill={placedAbove}
        onToast={pushToast}
      />

      {/* the chain target picker pushes like the launcher's, picking one lands
          the shared draft and the editor screen takes over */}
      {chainPicking && (
        <ChainPickerScreen
          parentId={sessionId}
          onClose={() => setChainPicking(false)}
          onPick={(childId) => {
            setChainPicking(false)
            setChainDraft({ parentId: sessionId, childId })
          }}
          onQueueNew={() => {
            setChainPicking(false)
            setQueueDraft({ parentId: sessionId })
          }}
        />
      )}
      {/* the rename editor rides its own history layer, the same stored-title
          edit the launcher rows open */}
      {renaming && (
        <RenameLayer sessionId={sessionId} label={label} onDone={() => setRenaming(false)} />
      )}

      <Toasts
        toasts={toasts}
        onDismiss={dismissToast}
        onPause={pauseToast}
        onResume={resumeToast}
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
  steering = false,
  ended,
  pinned,
  onPin,
  onQueueNew,
  onChainAfter,
  onGroup,
  onRename,
  onCopyId,
  onRewind,
  onTools,
  onSettings,
  onGlobalSettings,
}: {
  steering?: boolean
  ended: boolean
  pinned: boolean
  onPin: () => void
  onQueueNew: () => void
  onChainAfter: () => void
  onGroup: () => void
  onRename: () => void
  onCopyId: () => void
  onRewind: () => void
  onTools: () => void
  onSettings: () => void
  onGlobalSettings: () => void
}): ReactElement {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)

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
          {item(pinned ? 'Unpin' : 'Pin', onPin)}
          {!ended && !steering && item('Chain new session…', onQueueNew)}
          {!ended && !steering && item('Chain after…', onChainAfter)}
          {item('Group…', onGroup)}
          {item('Rename…', onRename)}
          {item('Copy session id', onCopyId)}
          {!steering && item('Rewind', onRewind)}
          {!steering && item('Tools', onTools)}
          {!steering && item('Agent settings', onSettings)}
          {item('Global settings', onGlobalSettings)}
        </OverlayMenu>
      )}
    </>
  )
}
