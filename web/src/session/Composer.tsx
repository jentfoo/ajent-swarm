import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'

import { describeError } from '../api/errors'
import { sessions as sessionAPI } from '../api/endpoints'
import { AttachIcon, SearchIcon } from '../ui/icons'
import { useSessionDrag } from '../ui/dndContext'
import { PromptEditor, type PromptEditorHandle, type PromptRecall } from '../ui/PromptEditor'
import { touchKeyboard } from '../ui/touchKeyboard'
import { AttachmentChips } from './AttachmentChips'
import { classifyLine, submittedLine } from './lineKind'
import { pasteImageFiles } from './pasteImages'
import { useSubmitPress } from './submitPress'
import { textAccept, useAttachments } from './useAttachments'
import { useFileDrop } from './useFileDrop'

// SubmitVerb names the composer's two submit verbs, each guarding its own
// in-flight set: a sent copy and a parked one are distinct actions.
type SubmitVerb = 'send' | 'queue'

// submitWire routes every verb onto its endpoint, both sharing one body shape.
const submitWire: Record<SubmitVerb, typeof sessionAPI.submit> = {
  send: sessionAPI.submit,
  queue: sessionAPI.queue,
}

// stagedHint and excludedHint state shell staging: a `!` run's output rides
// the user's next message, a `!!` run never reaches the model. They swap in
// as the placeholder and label the marker glyph while a shell draft is up.
export const stagedHint = 'Shell run — output rides your next message'
export const excludedHint = 'Shell run — display only, never reaches the model'

// ComposerRecall names the session composer's recall wiring: the shared prompt
// editor's PromptRecall, filled from the session transcript and the workspace
// mirror. The alias keeps the composer's props reading its own contract.
export type ComposerRecall = PromptRecall

// ComposerProps keeps the submit flow beside SessionView: it mints the
// pendingId, applies optimistic rows, and clears the draft only once the wire
// accepts a line, a refused one keeps its text (composer-draft-policy.md).
export interface ComposerProps {
  sessionId: string
  value: string // the controlled draft; recall fills it from above
  onChange: (text: string) => void
  disabled: boolean // a dialog holds input or the stream is not live
  disabledReason: string
  // onSubmitted paints the optimistic row, parked marking a queued copy
  onSubmitted: (line: string, pendingId: string, parked: { parked: boolean }) => void
  onSubmitFailed: (pendingId: string) => void // a refused submit never queued
  // stop rides beside Send, the surface decides when a streaming turn shows it
  stop?: { onClick: () => void; busy: boolean }
  // steering marks a one-shot run: no Queue, Send steers the running turn
  steering?: boolean
  // prompt recall: the Ctrl+R history search and the arrows that browse its
  // list after an accept
  recall: ComposerRecall
}

// Composer is the prompt line: the shared PromptEditor carries the editing
// keys, @-completion, slash menu and history search against this session,
// while the composer adds the submit flow, attachments, shell affordances and
// the toolbar. Enter sends on fine pointers while Shift+Enter and Ctrl/Cmd+J
// insert newlines, touch inverts Enter to a newline and Send submits. Prompts
// mint a client pendingId, slash and shell lines submit as-is, attachments
// upload under swarm's state directory dropping an @<abs path> reference,
// since submits are text-only. A draft opening with `!` or `!!` shows
// shell-mode affordances (marker, staging hint, Run label) mirroring ajent's
// dispatch. Queue parks the draft beside Send, holding it in swarm until the
// session's provider has been idle for the park window before the same
// submit runs. A steering composer (a one-shot run) offers no Queue. A
// leading space rides the wire as ajent's literal-prompt escape, so an
// escaped draft stays a plain prompt however command- or shell-shaped it
// looks.
export function Composer({
  sessionId,
  value,
  onChange,
  disabled,
  disabledReason,
  onSubmitted,
  onSubmitFailed,
  stop,
  steering = false,
  recall,
}: ComposerProps) {
  // submitError stays apart from the attach error: a refused submit marks the
  // prompt invalid and describes the field, a failed attach names its files
  // and leaves the prompt alone.
  const [submitError, setSubmitError] = useState('')
  const submitErrorId = useId()
  const attachErrorId = useId()

  // valueRef mirrors the controlled prop so the submit continuation compares
  // against what the composer holds now, not at send time. The layout effect
  // commits with its render, before a reply's task can interleave.
  const valueRef = useRef(value)
  // typedSinceSend flags edits made while a submit is on the wire: an
  // acceptance must never clear them (a retype included).
  const typedSinceSend = useRef(false)
  useLayoutEffect(() => {
    valueRef.current = value
  })

  // each landed group appends its references to the live draft (valueRef
  // current, not the selection-time value), so typing and prefills during an
  // upload survive
  const onLanded = useCallback(
    (refs: string[]) => {
      const draft = valueRef.current
      onChange(draft === '' ? refs.join('\n\n') : `${draft}\n\n${refs.join('\n\n')}`)
    },
    [onChange],
  )
  const {
    uploads,
    attaching,
    error: attachError,
    setError: setAttachError,
    attach,
    removeUpload,
    reset: resetUploads,
    fileRef,
    isAttaching,
  } = useAttachments(sessionId, { disabled, onLanded })

  // clearErrors drops both messages with the edit that answers them
  const clearErrors = useCallback(() => {
    setSubmitError('')
    setAttachError('')
  }, [setAttachError])

  // areaRef is the shared editor's textarea, read here for the touch submit
  // press policy; boxRef anchors every popup layer the editor portals
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<PromptEditorHandle>(null)

  // editDraft is the editor's change path: every user edit counts as typed
  // and answers the field's error text, unlike the programmatic draft writes
  // attachments land through onChange directly.
  const editDraft = (next: string) => {
    typedSinceSend.current = true
    clearErrors()
    onChange(next)
  }

  // inFlight holds every unanswered submission's line, one set per verb: an
  // impatient press cannot fire the same submission twice before its reply
  // lands, and a send never blocks an identical queue (or vice versa). Lines
  // key it because slash and shell submits mint no pendingId.
  const inFlight = useRef<Record<SubmitVerb, Set<string>>>({
    send: new Set(),
    queue: new Set(),
  })

  // Shell affordances follow the line ajent will see, the submitted draft
  // with its leading-space escape intact. Marker, hint and the Run label
  // track each keystroke and stand down on an empty or escaped draft.
  const line = submittedLine(value)
  const kind = classifyLine(line)
  const excluded = kind === 'shell-excluded'
  const shell = excluded || kind === 'shell'

  const sendPress = useSubmitPress(areaRef, line === '', disabled || attaching)

  // submitLine lands one draft line through its verb's endpoint: prompts mint
  // the client pendingId that paints an optimistic row, slash and shell lines
  // commit as-is. The draft stays put until the reply: a refusal keeps its
  // text, acceptance clears it solely when typing has not already reshaped it.
  const submitLine = useCallback(
    async (draft: string, verb: SubmitVerb, failureText: string) => {
      const line = submittedLine(draft)
      if (line === '' || disabled || isAttaching()) return
      if (inFlight.current[verb].has(line)) return
      // Shell runs and slash commands commit no message entry, so only
      // prompts paint an optimistic row, classification matches ajent's
      // dispatch, so an escaped or pasted `/`-opening prompt still paints.
      const isPrompt = classifyLine(line) === 'prompt'
      const pendingId = isPrompt ? newPendingID() : undefined
      if (pendingId !== undefined) {
        onSubmitted(line, pendingId, { parked: verb === 'queue' })
      }
      inFlight.current[verb].add(line)
      typedSinceSend.current = false
      clearErrors()
      try {
        await submitWire[verb](sessionId, line, pendingId)
      } catch (err) {
        if (pendingId !== undefined) onSubmitFailed(pendingId)
        setSubmitError(describeError(err, failureText))
        return // the refused text stays right where it is
      } finally {
        inFlight.current[verb].delete(line)
      }
      if (!typedSinceSend.current && valueRef.current === draft) {
        onChange('')
        resetUploads() // the sent prompt takes its chips with it
      }
    },
    [
      disabled,
      sessionId,
      onChange,
      clearErrors,
      onSubmitted,
      onSubmitFailed,
      resetUploads,
      isAttaching,
    ],
  )

  // send submits one draft line exactly as typed in the editor.
  const send = useCallback(
    (draft: string) => submitLine(draft, 'send', 'Submit failed.'),
    [submitLine],
  )

  // queue parks one draft line for the session's next idle point: the same
  // optimistic row and draft rules as send, only the endpoint differs.
  const queue = useCallback(
    (draft: string) => submitLine(draft, 'queue', 'Queue failed.'),
    [submitLine],
  )

  const onFormSubmit = (ev: FormEvent) => {
    ev.preventDefault()
    void send(value)
  }

  // File drops ride the picker's attach path. Readiness is event-time: the
  // editor answers whether its history search holds the field right now, a
  // value render cannot see.
  const { dragging: sessionDragging } = useSessionDrag()
  const drop = useFileDrop({
    enabled: () =>
      !disabled &&
      !attaching &&
      sessionDragging === null &&
      !(editorRef.current?.searchOpen() ?? false),
    onDrop: (files) => void attach(files),
  })
  const fileDragging = drop.dragging && !disabled && !attaching && sessionDragging === null

  return (
    <form
      className={fileDragging ? 'composer file-drag' : 'composer'}
      onSubmit={onFormSubmit}
      {...drop.dragEnterProps}
      {...drop.dragOverProps}
      {...drop.dragLeaveProps}
      {...drop.dropProps}
    >
      {submitError !== '' && (
        <p className="error-text" id={submitErrorId} role="alert">
          {submitError}
        </p>
      )}
      {attachError !== '' && (
        <p className="error-text" id={attachErrorId} role="alert">
          {attachError}
        </p>
      )}
      {uploads.length > 0 && <AttachmentChips uploads={uploads} onRemove={removeUpload} />}
      <div className="composer-box" ref={boxRef}>
        <PromptEditor
          ref={editorRef}
          value={value}
          onChange={editDraft}
          source={{ kind: 'session', sessionId }}
          recall={recall}
          disabled={disabled}
          placeholder={
            disabled
              ? disabledReason
              : excluded
                ? excludedHint
                : shell
                  ? stagedHint
                  : touchKeyboard
                    ? `${steering ? 'Steer the running turn' : 'Send a prompt'} — Enter for newline, Send to submit`
                    : `${steering ? 'Steer the running turn' : 'Send a prompt'} — Enter to send, Shift+Enter for newline`
          }
          aria-label="Prompt"
          aria-invalid={submitError !== '' ? true : undefined}
          aria-describedby={submitError !== '' ? submitErrorId : undefined}
          rows={1}
          autosize
          textareaRef={areaRef}
          anchorRef={boxRef}
          onEnter={(draft) => void send(draft)}
          onPaste={(ev) => {
            // pasted screenshots upload through the picker's path, anything
            // else keeps default handling, so plain-text and mixed clipboards
            // still paste as text
            const images = pasteImageFiles(ev.clipboardData)
            if (images === null) return
            ev.preventDefault()
            void attach(images)
          }}
          leading={
            shell ? (
              <span
                className={excluded ? 'composer-kind excluded' : 'composer-kind'}
                title={excluded ? excludedHint : stagedHint}
                aria-hidden="true"
              >
                {excluded ? '!!' : '!'}
              </span>
            ) : undefined
          }
        />
        {/* attach and send ride beside the prompt, Queue parks a draft
            below them spanning the toolbar */}
        <div className="composer-side">
          <div className="composer-actions">
            <input
              ref={fileRef}
              type="file"
              accept={textAccept}
              multiple
              hidden
              data-testid="attach-input"
              onChange={(ev) => void attach(ev.target.files)}
            />
            {/* touch has no modifier keys, so the search rides the toolbar */}
            {touchKeyboard && (
              <button
                type="button"
                className="icon-btn"
                disabled={disabled}
                onClick={() => editorRef.current?.openSearch()}
                aria-label="Search prompt history"
                title="Search prompt history"
              >
                <SearchIcon />
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              disabled={disabled || attaching}
              onClick={() => fileRef.current?.click()}
              aria-label="Attach files"
              title="Attach images or text files"
            >
              {attaching ? '…' : <AttachIcon />}
            </button>
            {/* stop rides beside Send, ahead of it in the touch order */}
            {stop && (
              <button type="button" onClick={stop.onClick} disabled={stop.busy}>
                {stop.busy ? 'Stopping…' : 'Stop'}
              </button>
            )}
            <button
              className={sendPress.className('primary')}
              type="submit"
              disabled={sendPress.disabled}
              {...sendPress.handlers}
            >
              {shell ? 'Run' : 'Send'}
            </button>
          </div>
          {/* Queue parks the draft for the session's next idle point */}
          {!steering && (
            <button
              className="composer-queue"
              type="button"
              disabled={sendPress.disabled}
              onClick={() => void queue(value)}
              aria-label="Queue prompt for the next idle point"
              title="Send once this session's provider has been idle for 1 minute"
            >
              Queue
            </button>
          )}
        </div>
      </div>
    </form>
  )
}

// newPendingID mints the correlation pairing an optimistic row with its reply.
function newPendingID(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `p${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`
}
