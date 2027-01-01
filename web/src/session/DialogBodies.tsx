import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactElement, ReactNode } from 'react'

import { useLatest } from '../hooks/primitives/useLatest'
import type { DialogOutcome } from '../state/eventApplier'
import { useSubmitPress } from './submitPress'

// Resolved chips linger a moment so an answer is visible, then leave on their
// own: dialogs settled elsewhere never park under the dock until the cap.
export const outcomeChipTtlMs = 1_500

// ResolvedChip is the answered-elsewhere chip every dock renders. It
// self-dismisses shortly after appearing and leaves on click, so an answer
// decided elsewhere never lingers in view or store state, the timer is per id
// and ignores parent re-renders. Touch surfaces read the detail inline,
// desktop keeps the same line one hover away.
export function ResolvedChip({
  outcome,
  onDismiss,
  inlineDetail = false,
}: {
  outcome: DialogOutcome
  onDismiss: (dialogId: number) => void
  inlineDetail?: boolean
}): ReactElement {
  const dismissRef = useLatest(onDismiss)
  useEffect(() => {
    const timer = setTimeout(() => dismissRef.current(outcome.id), outcomeChipTtlMs)
    return () => clearTimeout(timer)
  }, [outcome.id, dismissRef])

  // precedence: cancelled, multi-pick, single pick, plain answer, close
  let detail = 'closed'
  if (outcome.cancelled) detail = 'cancelled'
  else if (outcome.indexes !== undefined && outcome.indexes.length > 0)
    detail = `answered: options ${outcome.indexes.map((i) => i + 1).join(', ')}`
  else if (outcome.index !== undefined) detail = `answered: option ${outcome.index + 1}`
  else if (outcome.answered) detail = 'answered'
  const title = `Dialog ${outcome.id} answered elsewhere — ${detail}`
  return (
    <button
      type="button"
      className="card resolved-dialog"
      role="status"
      title={title}
      onClick={() => onDismiss(outcome.id)}
    >
      {inlineDetail ? title : outcome.cancelled ? 'Dialog cancelled' : 'Dialog answered'}
    </button>
  )
}

// AnswerForm is the one free-text answer body behind every text surface: the
// input (masked for secrets), the optional show toggle, the chat toggle when
// the dialog offers one, and the send button. onSend reports whether the
// resolve landed: false keeps the typed text for another try, true clears it
// only if typing has not reshaped it meanwhile, void answers (secrets) clear
// at once. autoFocus stays opt-in so only a chrome whose focus policy allows
// the caret passes it.
export function AnswerForm({
  masked = false,
  showToggle = false,
  chat = false,
  autoFocus = false,
  busy,
  trim = false,
  ariaLabel = 'Dialog answer',
  onSend,
}: {
  masked?: boolean
  showToggle?: boolean
  chat?: boolean
  autoFocus?: boolean
  busy: boolean
  trim?: boolean
  ariaLabel?: string
  onSend: (text: string) => void | boolean | Promise<boolean>
}): ReactElement {
  const [text, setText] = useState('')
  const [asChat, setAsChat] = useState(false)
  const [show, setShow] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const empty = trim ? text.trim() === '' : text === ''
  const press = useSubmitPress(inputRef, empty, busy)
  const submit = async (ev: FormEvent) => {
    ev.preventDefault()
    // the disabled button blocks clicks, Enter still submits while busy
    if (busy || empty) return
    const sent = text
    const landed = await onSend(sent)
    setText((cur) => {
      if (landed === false) return cur // a refusal keeps its draft
      if (landed === true && cur !== sent) return cur // typing reshaped it
      return ''
    })
  }
  return (
    <form onSubmit={submit} className="dialog-text">
      <div className={showToggle ? 'secret-row' : undefined}>
        <input
          ref={inputRef}
          type={masked && !show ? 'password' : 'text'}
          value={text}
          autoFocus={autoFocus}
          aria-label={ariaLabel}
          onChange={(ev) => setText(ev.target.value)}
        />
        {showToggle && (
          <button type="button" onClick={() => setShow(!show)} aria-pressed={show}>
            {show ? 'Hide' : 'Show'}
          </button>
        )}
      </div>
      {chat && (
        <label className="chat-toggle">
          <input type="checkbox" checked={asChat} onChange={(ev) => setAsChat(ev.target.checked)} />
          reply in my own words
        </label>
      )}
      <button
        type="submit"
        className={press.className()}
        disabled={press.disabled}
        {...press.handlers}
      >
        Answer{chat && asChat ? ' (chat)' : ''}
      </button>
    </form>
  )
}

// TextAnswer is the free-text answer body: the input, the chat toggle when the
// dialog offers one, and the send button. onSend reports whether the resolve
// landed: a refusal keeps the typed text for another try, secrets never retain
// (DialogCardBody). autoFocus stays opt-in so only a chrome whose focus policy
// allows the caret passes it.
export function TextAnswer({
  busy,
  chat,
  autoFocus = false,
  onSend,
}: {
  busy: boolean
  chat: boolean
  autoFocus?: boolean
  onSend: (text: string) => Promise<boolean>
}): ReactElement {
  return <AnswerForm busy={busy} chat={chat} autoFocus={autoFocus} trim onSend={onSend} />
}

// useMultiPick owns one multi dialog's checked set, so both chromes share the
// membership rule while placing their own confirm control.
export function useMultiPick(): { picked: number[]; toggle: (index: number) => void } {
  const [picked, setPicked] = useState<number[]>([])
  const toggle = useCallback(
    (index: number) =>
      setPicked((p) => (p.includes(index) ? p.filter((x) => x !== index) : [...p, index])),
    [],
  )
  return { picked, toggle }
}

// MultiPickList is the checkbox body of a multi dialog. Where the confirm
// button sits is card layout, so it rides in as children and stays with each
// chrome.
export function MultiPickList({
  options,
  picked,
  onToggle,
  children,
}: {
  options: string[]
  picked: number[]
  onToggle: (index: number) => void
  children?: ReactNode
}): ReactElement {
  return (
    <div className="multipick">
      {options.map((opt, i) => (
        <label key={i} className="multipick-row">
          <input type="checkbox" checked={picked.includes(i)} onChange={() => onToggle(i)} />
          {opt}
        </label>
      ))}
      {children}
    </div>
  )
}
