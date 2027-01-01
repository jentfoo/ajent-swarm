import { useState } from 'react'
import type { ReactElement } from 'react'

import type { InteractionPending } from '../api/types'
import { AnswerForm, MultiPickList, TextAnswer, useMultiPick } from './DialogBodies'
import { answerDigitCount, useDialogAnswerKeys } from './dialogKeys'
import { useDialogResolve } from './dialogResolve'
import type { DialogAnswerOutcome } from './dialogResolve'
import { isPermitDialog, permitNoteLabel, pickPermitOption, permitChoices } from './decisionNote'

// DialogCardLayout picks a card's control arrangement: compact one-row answers
// for the desktop dock, stacked full-width controls for touch.
type DialogCardLayout = 'compact' | 'touch'

interface DialogCardBodyProps {
  dialog: InteractionPending
  sessionId: string
  layout: DialogCardLayout
  head?: boolean
  // an ended run leaves its ask behind with no way to answer: the card
  // renders as inert context, every control is gone
  readOnly?: boolean
  onAnsweredLocally: (dialogId: number) => void
  onAnswerOutcome: DialogAnswerOutcome
  onNoteIntent: (answeredId: number, text: string, deny: boolean) => void
}

// DialogCardBody is the one dialog card body every dock renders. It dispatches
// on the shape flags, never the kind hint: a button list for options, checkbox
// list plus confirm for multi, text input with an optional chat toggle,
// password masking for secrets, cancel everywhere. On permit cards "Allow with
// note" is hidden: options never disable, and a typed note rides the Allow or
// Deny pick as a pending intent for the barrier's follow-up ask
// (decisionNote.ts).
//
// layout arranges controls only. head marks the focused dock's head card: it
// alone may take the caret on mount, later arrivals and background panes never
// steal it. Compact spends the grant on the head input and its digits
// (dialogKeys.ts), touch keeps taps caret-free and spends it only on the
// dedicated secret screen. readOnly swaps the whole body for the inert
// context card an ended run leaves behind.
export function DialogCardBody({
  dialog,
  sessionId,
  layout,
  head = false,
  readOnly = false,
  onAnsweredLocally,
  onAnswerOutcome,
  onNoteIntent,
}: DialogCardBodyProps): ReactElement {
  if (readOnly) return <EndedDialogBody dialog={dialog} />
  // touch secrets take over a dedicated screen with show and hide, every
  // other shape renders the standard card. The split holds no hooks, so one
  // dialog's flags flipping swaps the child instead of reordering hook calls.
  if (layout === 'touch' && dialog.secret === true) {
    return (
      <SecretDialogScreen
        dialog={dialog}
        sessionId={sessionId}
        head={head}
        onAnsweredLocally={onAnsweredLocally}
        onAnswerOutcome={onAnswerOutcome}
      />
    )
  }
  return (
    <StandardDialogBody
      dialog={dialog}
      sessionId={sessionId}
      layout={layout}
      head={head}
      onAnsweredLocally={onAnsweredLocally}
      onAnswerOutcome={onAnswerOutcome}
      onNoteIntent={onNoteIntent}
    />
  )
}

// DialogCardHead is the ask every card opens with: the subject line when the
// dialog carries one, and the prompt (or the kind placeholder when upstream
// sent neither text nor options).
function DialogCardHead({ dialog }: { dialog: InteractionPending }): ReactElement {
  return (
    <>
      {dialog.subject && <p className="muted mono">{dialog.subject}</p>}
      <p className="dialog-prompt">{dialog.prompt || `[${dialog.kind}]`}</p>
    </>
  )
}

// PermitNoteInput is the allow-with-note field permit cards offer; a focused
// note would keep a head card's digit keys for typing instead (dialogKeys.ts).
function PermitNoteInput({
  note,
  onChange,
}: {
  note: string
  onChange: (note: string) => void
}): ReactElement {
  return (
    <input
      className="dialog-note"
      placeholder={permitNoteLabel}
      aria-label={permitNoteLabel}
      value={note}
      onChange={(ev) => onChange(ev.target.value)}
    />
  )
}

// DialogCancelButton is the trailing cancel beside its refusal text.
function DialogCancelButton({
  busy,
  error,
  onCancel,
}: {
  busy: boolean
  error: string
  onCancel: () => void
}): ReactElement {
  return (
    <div className="dialog-cancel">
      <button type="button" disabled={busy} onClick={onCancel}>
        Cancel
      </button>
      {error && (
        <span className="error-text" role="alert">
          {' '}
          {error}
        </span>
      )}
    </div>
  )
}

// EndedDialogBody renders one dialog an ended run left pending: the ask and
// the choices it offered stay visible as context, no answer control exists
// because no resolve can land on a dead run. Layout collapses: with nothing to
// tap, touch and compact read the same.
function EndedDialogBody({ dialog }: { dialog: InteractionPending }): ReactElement {
  return (
    <div className="card dialog-card ended" data-dialog-id={dialog.id}>
      <DialogCardHead dialog={dialog} />
      {dialog.options !== undefined && (
        <ul className="dialog-options-ended">
          {dialog.options.map((label, i) => (
            <li key={i}>{label}</li>
          ))}
        </ul>
      )}
      <p className="muted">Unanswered when the session ended.</p>
    </div>
  )
}

// StandardDialogBody renders every shape that stays on a standard card, both
// arrangements alike: answers differ in placement, never in the resolve path.
function StandardDialogBody({
  dialog,
  sessionId,
  layout,
  head = false,
  onAnsweredLocally,
  onAnswerOutcome,
  onNoteIntent,
}: DialogCardBodyProps): ReactElement {
  // The autofocus decision pins at card mount: a stack position or dock focus
  // gained later never moves the caret, even if this card becomes the head.
  const [mayFocus] = useState(head)
  const [note, setNote] = useState('')
  const { busy, error, resolve } = useDialogResolve(
    sessionId,
    dialog.id,
    onAnsweredLocally,
    onAnswerOutcome,
  )
  const { picked, toggle } = useMultiPick()

  const multi = dialog.multi === true && dialog.options !== undefined
  const permit = isPermitDialog(dialog) && !multi

  // permit cards hide "Allow with note", other dialogs render every option
  const options = dialog.options ?? []
  const choices = permit
    ? permitChoices(options)
    : options.map((label, index) => ({ label, index }))

  // pickChoice is the one by-position answer over the rendered buttons: clicks
  // and digit keys both route here, so busy, settled and note-intent handling
  // stay identical
  const pickChoice = (pos: number) => {
    const choice = choices[pos]
    if (busy || choice === undefined) return // digits past the list answer nothing
    const picked = permit ? pickPermitOption(options, choice.index, note) : { index: choice.index }
    if (picked.deny !== undefined) onNoteIntent(dialog.id, note, picked.deny)
    void resolve({ index: picked.index })
  }
  // digits stay a compact affordance: touch answers by tap, never by key
  useDialogAnswerKeys(
    layout === 'compact' && head && !multi && dialog.options !== undefined,
    (position) => pickChoice(position - 1),
  )

  if (layout === 'compact') {
    return (
      <div className="card dialog-card" data-dialog-id={dialog.id}>
        <DialogCardHead dialog={dialog} />
        {dialog.text === true && !dialog.secret && (
          <TextAnswer
            busy={busy}
            autoFocus={mayFocus}
            chat={dialog.chat === true}
            onSend={(text) => resolve({ text, chat: dialog.chat })}
          />
        )}
        {dialog.text === true && dialog.secret && (
          <SecretAnswer
            busy={busy}
            autoFocus={mayFocus}
            onSend={(text) => void resolve({ text })}
          />
        )}
        {multi && <MultiPickList options={dialog.options!} picked={picked} onToggle={toggle} />}
        {permit && (
          // no autofocus: a head card's digit keys answer its options, and a
          // focused note would keep them for typing instead (dialogKeys.ts)
          <PermitNoteInput note={note} onChange={setNote} />
        )}
        {/* one compact row for the whole barrier: answers plus cancel together */}
        <div className="dialog-actions">
          {multi ? (
            <button type="button" disabled={busy} onClick={() => void resolve({ indexes: picked })}>
              Confirm
            </button>
          ) : dialog.options !== undefined ? (
            choices.map((choice, pos) => {
              // only the head card answers digits (dialogKeys.ts), so only it
              // names them, aria-keyshortcuts exposes the key accessibly while
              // the hidden badge keeps the button's name its label alone
              const digit = head && pos < answerDigitCount ? String(pos + 1) : undefined
              return (
                <button
                  key={choice.index}
                  type="button"
                  disabled={busy}
                  aria-keyshortcuts={digit}
                  onClick={() => pickChoice(pos)}
                >
                  {digit && (
                    <span className="dialog-digit" aria-hidden="true">
                      {digit}
                    </span>
                  )}
                  {choice.label}
                </button>
              )
            })
          ) : null}
          <DialogCancelButton
            busy={busy}
            error={error}
            onCancel={() => void resolve({ cancel: true })}
          />
        </div>
      </div>
    )
  }

  return (
    // touch cards stack full-width controls against the 44px target floor:
    // permit and deny answer as separate large buttons, never a compact
    // one-liner, and option buttons carry no digit badge because digits only
    // ever answer the desktop head card (dialogKeys.ts), so naming them here
    // would lie
    <div className="card dialog-card touch" data-dialog-id={dialog.id}>
      <DialogCardHead dialog={dialog} />
      {permit && <PermitNoteInput note={note} onChange={setNote} />}
      {multi ? (
        <MultiPickList options={dialog.options!} picked={picked} onToggle={toggle}>
          <button
            className="primary"
            type="button"
            disabled={busy}
            onClick={() => void resolve({ indexes: picked })}
          >
            Confirm
          </button>
        </MultiPickList>
      ) : dialog.options !== undefined ? (
        // the answer rides each option's own tap, so nothing depends on a
        // compact row
        choices.map((choice, pos) => (
          <button
            key={choice.index}
            type="button"
            className="dialog-choice"
            disabled={busy}
            onClick={() => pickChoice(pos)}
          >
            {choice.label}
          </button>
        ))
      ) : null}
      {dialog.text === true && (
        <TextAnswer
          busy={busy}
          chat={dialog.chat === true}
          onSend={(text) => resolve({ text, chat: dialog.chat })}
        />
      )}
      <DialogCancelButton
        busy={busy}
        error={error}
        onCancel={() => void resolve({ cancel: true })}
      />
    </div>
  )
}

// SecretAnswer masks its input, the answer's text never echoes anywhere.
function SecretAnswer({
  busy,
  autoFocus,
  onSend,
}: {
  busy: boolean
  autoFocus: boolean
  onSend: (text: string) => void
}) {
  return (
    <AnswerForm
      masked
      busy={busy}
      autoFocus={autoFocus}
      ariaLabel="Secret answer"
      onSend={onSend}
    />
  )
}

// SecretDialogScreen takes over the view: a dedicated screen keeps the answer
// off shared screens, with show and hide toggling the masked input. head is
// the dock's focus grant, spent once as a mount-time autofocus.
function SecretDialogScreen({
  dialog,
  sessionId,
  head,
  onAnsweredLocally,
  onAnswerOutcome,
}: {
  dialog: InteractionPending
  sessionId: string
  head: boolean
  onAnsweredLocally: (dialogId: number) => void
  onAnswerOutcome: DialogAnswerOutcome
}): ReactElement {
  // the autofocus decision pins at card mount: a grant gained later never
  // moves the caret, matching the standard body
  const [mayFocus] = useState(head)
  const { busy, error, resolve } = useDialogResolve(
    sessionId,
    dialog.id,
    onAnsweredLocally,
    onAnswerOutcome,
  )

  return (
    <div className="card dialog-card touch secret-screen" data-dialog-id={dialog.id}>
      <DialogCardHead dialog={dialog} />
      <AnswerForm
        masked
        showToggle
        autoFocus={mayFocus}
        busy={busy}
        ariaLabel="Secret answer"
        onSend={(answer) => {
          // the answer's text never echoes anywhere, the form's clear keeps a
          // wrong tap from resubmitting a stale value
          void resolve({ text: answer })
        }}
      />
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      {/* not DialogCancelButton: its .dialog-cancel wrapper has no touch-floor
          rule, this .dialog-actions row keeps the 44px Cancel on phones */}
      <div className="dialog-actions">
        <button type="button" disabled={busy} onClick={() => void resolve({ cancel: true })}>
          Cancel
        </button>
      </div>
    </div>
  )
}
