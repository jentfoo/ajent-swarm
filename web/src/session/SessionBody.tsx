import type { ReactNode } from 'react'

import { useAttention } from '../providers/workspace'
import { submitTurnEnd } from '../state/attention'
import { ChainStrip } from './ChainStrip'
import { Composer } from './Composer'
import { DialogDock } from './DialogDock'
import { dialogAnswerProps } from './dialogResolve'
import { EndedResume } from './EndedResume'
import { Notices } from './Notices'
import { PhaseBanner } from './phases'
import { QueuedPrompts } from './QueuedPrompts'
import { StatusBar } from './StatusBar'
import { TranscriptView } from './TranscriptView'
import { TurnEndAnnouncement } from './TurnEndAnnouncement'

import { useSessionEscape } from './useSessionEscape'
import type { SessionCompose } from './useSessionCompose'
import { AgentJobsProvider, useAgentJobs } from './useAgentJobs'
import { LiveThinkingProvider } from './LiveStreamBlock'
import { ToastProvider } from '../ui/toastContext'
import { Toasts } from '../ui/Toasts'

interface SessionBodyProps {
  compose: SessionCompose
  // autoFocusDialogs hands the head dialog the caret; desktop passes `focused`,
  // background panes stay inert
  autoFocusDialogs?: boolean
  // the host's route id: an ended deep link's snapshot never names its
  // session, and the resume target rides this
  sessionId: string
  // interruptEnabled gates Escape's interrupt binding, desktop passes
  // `focused`, background panes stand down (one-shots are gated in the hook)
  interruptEnabled?: boolean
  // onRewindGesture fires on the idle double-Esc pair; desktop opens its
  // RewindDialog, mobile leaves it unset and keeps the menu entry
  onRewindGesture?: () => void
  header: ReactNode
  // resume carries the recorded launch facts the ended banner's resume reads
  resume: { workspace: string; model: string | undefined; commandPrefix: string | undefined }
  // rewindChrome renders where desktop mounts RewindDialog, before the composer
  rewindChrome?: ReactNode
  // layers render after the status bar: the mobile sheets, picker and editor
  layers?: ReactNode
  // endedTrailing rides inside the ended banner, mobile's transcript link
  endedTrailing?: ReactNode
  // placeholder, when set and dialogs wait, replaces the composer and the
  // status bar, handing their room to the answer cards
  placeholder?: (dialogCount: number) => ReactNode
  // touch shapes the dialog dock for phones
  touch?: boolean
  pullDownToLatest?: boolean
}

// SessionBody is the one body both session screens share, rendered in the
// order every surface shows it: ended banner or phase, transcript, turn-end
// announcement, notices, the dialog dock, the chain strip, queued prompts,
// the rewind chrome, the composer (or the host's placeholder), the status
// bar, the host's layers and the toast stack. It owns the sub-agent listing
// and the Escape partition, and scopes one ToastProvider so everything under
// it reports through useToastFn instead of an onToast prop.
export function SessionBody(props: SessionBodyProps): ReactNode {
  const { compose } = props
  return (
    <ToastProvider push={compose.pushToast}>
      <SessionBodyInner {...props} />
    </ToastProvider>
  )
}

function SessionBodyInner({
  compose,
  sessionId,
  autoFocusDialogs,
  interruptEnabled,
  onRewindGesture,
  header,
  resume,
  rewindChrome,
  layers,
  endedTrailing,
  placeholder,
  touch,
  pullDownToLatest,
}: SessionBodyProps): ReactNode {
  const { state, phase, loadOlder, dispatch } = compose.channel
  const { acknowledgeDialog, acknowledgeTurn, itemFor } = useAttention()
  const snap = state.snapshot
  const { dialogs, composerDisabled, disabledReason, ended, working, oneshot } = compose

  // A live dialog holding the turn takes the composer's and the status bar's
  // room below. An ended run owes no answer, so it keeps both and its composer
  // names how the run stopped.
  const dialogWaiting = placeholder !== undefined && dialogs.length > 0 && !ended.show

  // sub-agent job records are pull-only: re-listed while any job is live, so
  // the chips band and poll cards carry stop controls and real statuses
  const agentJobs = useAgentJobs(sessionId, snap.activity, snap.status?.segments)
  // Escape interrupts while a turn runs, the idle pair opens the rewind picker
  const { interrupt, stopBusy } = useSessionEscape({
    sessionId,
    working,
    oneshot,
    phase,
    dialogs: dialogs.length,
    enabled: interruptEnabled,
    onRewind: onRewindGesture,
  })

  return (
    <>
      {header}

      {ended.show ? (
        <div className="banner warn" role="status">
          {ended.text}{' '}
          <EndedResume
            sessionId={sessionId}
            workspace={resume.workspace}
            model={resume.model}
            commandPrefix={resume.commandPrefix}
          />{' '}
          {endedTrailing}
        </div>
      ) : (
        // the ended story outranks a transient phase: a recorded exit never
        // reconnects, so the connecting banner stands down behind it
        <PhaseBanner phase={phase} />
      )}

      <AgentJobsProvider jobs={agentJobs}>
        <LiveThinkingProvider onToggle={(open) => dispatch({ type: 'liveThinkingToggled', open })}>
          <TranscriptView state={state} loadOlder={loadOlder} pullDownToLatest={pullDownToLatest} />
          <TurnEndAnnouncement state={state} />
        </LiveThinkingProvider>
      </AgentJobsProvider>

      <Notices notices={state.notices} />
      <DialogDock
        touch={touch}
        sessionId={sessionId}
        autoFocusDialogs={autoFocusDialogs}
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
        onEdit={() => void compose.recallToEdit()}
        onEditParked={(pendingId) => void compose.recallParked(pendingId)}
      />
      {rewindChrome}
      {dialogWaiting ? (
        placeholder!(dialogs.length)
      ) : (
        <Composer
          sessionId={sessionId}
          value={compose.draft}
          onChange={compose.setDraft}
          disabled={composerDisabled}
          disabledReason={disabledReason}
          onSubmitted={(line, pendingId, { parked }) => {
            dispatch({ type: 'pendingSubmitted', pendingId, text: line, parked })
            // Sending feedback counts as acting: the raised review row's
            // server turn end settles, a later turn will re-raise.
            acknowledgeTurn(sessionId, submitTurnEnd(itemFor(sessionId, state.pid)))
          }}
          onSubmitFailed={(pendingId) => dispatch({ type: 'pendingFailed', pendingId })}
          recall={compose.recall}
          steering={oneshot}
          stop={working ? { onClick: interrupt, busy: stopBusy } : undefined}
        />
      )}
      {!dialogWaiting && <StatusBar snap={snap} live={state.live} />}

      {layers}

      <Toasts
        toasts={compose.toasts}
        onDismiss={compose.dismissToast}
        onPause={compose.pauseToast}
        onResume={compose.resumeToast}
      />
    </>
  )
}
