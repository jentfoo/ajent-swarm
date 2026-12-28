import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import type { DragEvent, FormEvent } from 'react'

import { describeError } from '../api/errors'
import { sessions as sessionAPI } from '../api/endpoints'
import { AttachIcon, CheckIcon, CircleXIcon, CloseIcon, SearchIcon } from '../ui/icons'
import { useSessionDrag } from '../ui/dndContext'
import { PromptEditor, type PromptEditorHandle, type PromptRecall } from '../ui/PromptEditor'
import { touchKeyboard } from '../ui/touchKeyboard'
import { classifyLine, submittedLine } from './lineKind'
import { pasteImageFiles } from './pasteImages'
import { useSubmitPress } from './submitPress'
import { Spinner } from './Spinner'

// inlineFileCapBytes bounds a text attachment's inlined body, anything
// larger uploads as an @path reference instead.
const inlineFileCapBytes = 64 << 10

// attachConcurrency caps the uploads in flight at once: a local service takes
// a few parallel posts, dozens at once would burst.
const attachConcurrency = 3

// textExts are the extensions that read as text whatever MIME the browser
// reports for them: source files often arrive with an empty file.type.
const textExts = [
  'cfg',
  'conf',
  'css',
  'go',
  'html',
  'js',
  'json',
  'jsx',
  'log',
  'md',
  'py',
  'rs',
  'sh',
  'sql',
  'toml',
  'ts',
  'tsx',
  'txt',
  'yaml',
  'yml',
]

// textAccept lists the file picker's types: images ride the @path flow, text
// files inline into the draft as fenced blocks.
const textAccept = `image/*,text/*,${textExts.map((ext) => `.${ext}`).join(',')}`

const textExtRe = new RegExp(`\\.(${textExts.join('|')})$`, 'i')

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

// isTextFile reports whether a picked file should inline as text rather than
// upload. Extension covers servers that skip the type check.
function isTextFile(file: File): boolean {
  if (file.type.startsWith('text/') || file.type === 'application/json') return true
  return textExtRe.test(file.name)
}

// UploadStatus is one attachment's lifecycle: queued behind the concurrency
// limit, on the wire, landed, or refused.
type UploadStatus = 'pending' | 'uploading' | 'done' | 'failed'

// UploadItem is one attachment chip: the file's name, its state and the @path
// an upload landed at, absent for a file inlined into the draft.
interface UploadItem {
  id: string
  name: string
  status: UploadStatus
  reference?: string
}

// UploadJob is one file in the attach pool: the file and the chip tracking it.
interface UploadJob {
  file: File
  id: string
}

// UploadOutcome settles one file: the reference it landed, the copy of its
// refusal, or neither when its chip was dropped before the turn came.
type UploadOutcome =
  { name: string; reference: string } | { name: string; error: string } | { name: string }

// uploadWords names each chip's state for sighted readers, never a progress
// percentage: the endpoint reports none.
const uploadWords: Record<UploadStatus, string> = {
  pending: 'Queued',
  uploading: 'Uploading',
  done: 'Attached',
  failed: 'Failed',
}

// ComposerProps keeps the submit flow beside SessionView: it mints the
// pendingId, applies optimistic rows, and clears the draft only once the wire
// accepts a line, a refused one keeps its text (composer-draft-policy.md).
export interface ComposerProps {
  sessionId: string
  value: string // the controlled draft; recall fills it from above
  onChange: (text: string) => void
  disabled: boolean // a dialog holds input or the stream is not live
  disabledReason: string
  onSubmit: (line: string, pendingId: string) => void // paints the optimistic row
  onSubmitFailed: (pendingId: string) => void // a refused submit never queued
  // onQueue parks the line for the session's next idle point, painting the
  // same optimistic row in its parked state
  onQueue: (line: string, pendingId: string) => void
  onQueueFailed: (pendingId: string) => void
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
  onSubmit,
  onSubmitFailed,
  onQueue,
  onQueueFailed,
  stop,
  steering = false,
  recall,
}: ComposerProps) {
  // submitError and attachError stay apart: a refused submit marks the prompt
  // invalid and describes the field, a failed attach names its files and
  // leaves the prompt alone.
  const [submitError, setSubmitError] = useState('')
  const [attachError, setAttachError] = useState('')
  // uploads tracks the running batch's chips, a mid-batch join appends to
  // them, the next batch replaces them
  const [uploads, setUploads] = useState<UploadItem[]>([])
  // attaching flags a batch on the wire for the paperclip and stands Send
  // and Queue down, so a prompt never leaves before its references land;
  // attachingRef is the synchronous flag: the picker, a paste and a drop all
  // reach attach before the state could re-render, a mid-batch call joins the queue
  const [attaching, setAttaching] = useState(false)
  const attachingRef = useRef(false)
  // removedUploads drops a queued chip before its turn: the pool reads it when
  // that file would start
  const removedUploads = useRef(new Set<string>())
  // uploadQueue feeds the pump: the run's jobs wait here group by group, a
  // mid-batch paste joins the tail with its chip showing instead of dropping
  // the payload
  const uploadQueue = useRef<UploadJob[]>([])
  const submitErrorId = useId()
  const attachErrorId = useId()
  // clearErrors drops both messages with the edit that answers them
  const clearErrors = useCallback(() => {
    setSubmitError('')
    setAttachError('')
  }, [])

  const setUpload = useCallback((id: string, status: UploadStatus, reference?: string) => {
    setUploads((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, status, reference: reference ?? item.reference } : item,
      ),
    )
  }, [])

  const fileRef = useRef<HTMLInputElement>(null)
  // areaRef is the shared editor's textarea, read here for the touch submit
  // press policy; boxRef anchors every popup layer the editor portals
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<PromptEditorHandle>(null)
  // searchOpen mirrors the shared editor's history search, so the drop target
  // stands down while the overlay holds the composer's keys
  const [searchOpen, setSearchOpen] = useState(false)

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
    async (
      draft: string,
      verb: SubmitVerb,
      optimistic: (line: string, pendingId: string) => void,
      onFailed: (pendingId: string) => void,
      failureText: string,
    ) => {
      const line = submittedLine(draft)
      if (line === '' || disabled || attachingRef.current) return
      if (inFlight.current[verb].has(line)) return
      // Shell runs and slash commands commit no message entry, so only
      // prompts paint an optimistic row, classification matches ajent's
      // dispatch, so an escaped or pasted `/`-opening prompt still paints.
      const isPrompt = classifyLine(line) === 'prompt'
      const pendingId = isPrompt ? newPendingID() : undefined
      if (pendingId !== undefined) optimistic(line, pendingId)
      inFlight.current[verb].add(line)
      typedSinceSend.current = false
      clearErrors()
      try {
        await submitWire[verb](sessionId, line, pendingId)
      } catch (err) {
        if (pendingId !== undefined) onFailed(pendingId)
        setSubmitError(describeError(err, failureText))
        return // the refused text stays right where it is
      } finally {
        inFlight.current[verb].delete(line)
      }
      if (!typedSinceSend.current && valueRef.current === draft) {
        onChange('')
        setUploads([]) // the sent prompt takes its chips with it
      }
    },
    [disabled, sessionId, onChange, clearErrors],
  )

  // send submits one draft line exactly as typed in the editor.
  const send = useCallback(
    (draft: string) => submitLine(draft, 'send', onSubmit, onSubmitFailed, 'Submit failed.'),
    [submitLine, onSubmit, onSubmitFailed],
  )

  // queue parks one draft line for the session's next idle point: the same
  // optimistic row and draft rules as send, only the endpoint differs.
  const queue = useCallback(
    (draft: string) => submitLine(draft, 'queue', onQueue, onQueueFailed, 'Queue failed.'),
    [submitLine, onQueue, onQueueFailed],
  )

  const onFormSubmit = (ev: FormEvent) => {
    ev.preventDefault()
    void send(value)
  }

  // uploadOne carries one file to settlement, moving its chip along: an
  // inline-able text file lands as a fenced block, everything else posts to
  // the attach endpoint, a removed chip settles without its turn. Refusals
  // answer as an outcome, never a rejection, so one bad file cannot sink the
  // rest of its group.
  const uploadOne = useCallback(
    async ({ file, id }: UploadJob): Promise<UploadOutcome> => {
      if (removedUploads.current.has(id)) return { name: file.name }
      setUpload(id, 'uploading')
      try {
        const inlined =
          isTextFile(file) && file.size <= inlineFileCapBytes ? await readInline(file) : null
        if (inlined !== null) {
          setUpload(id, 'done')
          return { name: file.name, reference: inlined }
        }
        const res = await sessionAPI.attach(sessionId, file)
        const reference = `@${res.path}`
        setUpload(id, 'done', reference)
        return { name: file.name, reference }
      } catch (err) {
        setUpload(id, 'failed')
        return { name: file.name, error: describeError(err, 'Attach failed.') }
      }
    },
    [sessionId, setUpload],
  )

  // Attachments ride the workaround: images upload under swarm's state dir
  // and the draft gains an @<abs path> reference for vision models to inject.
  // Small text files inline as fenced blocks instead, so context sees them
  // without a round trip, oversize or unreadable ones fall back to uploading.
  // Up to attachConcurrency files ride the wire at once, each chip tracking
  // its own state, and each settled group appends its landed references to
  // the live draft (valueRef.current, not the selection-time value), so
  // typing and prefills during an upload survive. A partial failure keeps
  // the references that landed and names every file the run refused. A call
  // arriving mid-batch queues behind the running group with its chip
  // showing instead of dropping the payload: a paste is the one attach path
  // with no gate to refuse it. Paste, picker and drop share this one upload
  // path.
  const attach = useCallback(
    async (files: FileList | File[] | null) => {
      if (!files || files.length === 0 || disabled) return
      const jobs: UploadJob[] = Array.from(files, (file) => ({ file, id: newID('u') }))
      const chips: UploadItem[] = jobs.map(({ file, id }) => ({
        id,
        name: file.name,
        status: 'pending',
      }))
      if (attachingRef.current) {
        // mid-batch join: chips show at once, the pump runs the jobs once the
        // group on the wire settles
        setUploads((prev) => [...prev, ...chips])
        uploadQueue.current.push(...jobs)
        return
      }
      attachingRef.current = true
      removedUploads.current.clear()
      setAttaching(true)
      setAttachError('')
      setUploads(chips)
      uploadQueue.current.push(...jobs)
      const failures: { name: string; error: string }[] = []
      try {
        while (uploadQueue.current.length > 0) {
          const batch = uploadQueue.current.splice(0)
          const outcomes = await mapLimit(batch, attachConcurrency, uploadOne)
          const refs = outcomes.flatMap((outcome) =>
            'reference' in outcome ? [outcome.reference] : [],
          )
          if (refs.length > 0) {
            const draft = valueRef.current
            onChange(draft === '' ? refs.join('\n\n') : `${draft}\n\n${refs.join('\n\n')}`)
          }
          failures.push(
            ...outcomes.flatMap((outcome) =>
              'error' in outcome ? [{ name: outcome.name, error: outcome.error }] : [],
            ),
          )
          if (failures.length > 0) {
            // one refusal carries its reason, several name their files and
            // stay one readable line
            const names = failures.map((item) => item.name).join(', ')
            setAttachError(
              failures.length === 1
                ? `Could not attach ${names}: ${failures[0]!.error}`
                : `Could not attach ${names}.`,
            )
          }
        }
      } finally {
        attachingRef.current = false
        setAttaching(false)
        if (fileRef.current) fileRef.current.value = ''
      }
    },
    [disabled, onChange, uploadOne],
  )

  // removeUpload drops a queued chip before its turn. An in-flight upload keeps
  // running because the endpoint takes no abort signal, and a landed reference
  // is draft text now, so both stay read-only.
  const removeUpload = (id: string) => {
    removedUploads.current.add(id)
    setUploads((prev) => prev.filter((item) => item.id !== id))
  }

  // File drops ride the picker's attach path. Only a payload carrying files
  // claims a drop: a session drag belongs to its session surface's group drop,
  // a text drag keeps the textarea's own insertion. A file drop is always
  // cancelled whatever the composer's state, or the browser would open the
  // file in the tab, and only attaches while dropReady holds.
  const { dragging } = useSessionDrag()
  // dragDepth counts enter and leave pairs, so moving over a child element
  // never flickers the drop target off
  const [dragDepth, setDragDepth] = useState(0)
  const dropReady = !disabled && !attaching && dragging === null && !searchOpen
  const fileDragging = dragDepth > 0 && dropReady

  const onDragEnter = (ev: DragEvent<HTMLFormElement>) => {
    if (carriesFiles(ev)) setDragDepth((depth) => depth + 1)
  }

  const onDragOver = (ev: DragEvent<HTMLFormElement>) => {
    if (!carriesFiles(ev)) return
    ev.preventDefault() // an uncancelled dragover never delivers the drop
    ev.dataTransfer.dropEffect = 'copy'
  }

  const onDragLeave = (ev: DragEvent<HTMLFormElement>) => {
    if (carriesFiles(ev)) setDragDepth((depth) => Math.max(0, depth - 1))
  }

  const onDrop = (ev: DragEvent<HTMLFormElement>) => {
    if (!carriesFiles(ev)) return
    ev.preventDefault()
    setDragDepth(0)
    if (dropReady) void attach(ev.dataTransfer.files)
  }

  return (
    <form
      className={fileDragging ? 'composer file-drag' : 'composer'}
      onSubmit={onFormSubmit}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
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
      {uploads.length > 0 && (
        <ul className="composer-uploads" aria-label="Attachments">
          {uploads.map((item) => (
            <li key={item.id} className={`composer-upload ${item.status}`}>
              {/* the working glyph and the landed marks are decoration, the
                  status word beside them carries the state */}
              <span className="composer-upload-icon" aria-hidden="true">
                {item.status === 'uploading' ? (
                  <Spinner state="wait" />
                ) : item.status === 'done' ? (
                  <CheckIcon size={14} />
                ) : item.status === 'failed' ? (
                  <CircleXIcon size={14} />
                ) : null}
              </span>
              <span className="composer-upload-name" title={item.reference}>
                {item.name}
              </span>
              <span className="composer-upload-word">{uploadWords[item.status]}</span>
              {item.status === 'pending' && (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => removeUpload(item.id)}
                  aria-label={`Remove ${item.name}`}
                  title="Remove"
                >
                  <CloseIcon size={14} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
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
          onSearchOpenChange={setSearchOpen}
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
              className={sendPress.keyboardDismiss ? 'primary keyboard-dismiss' : 'primary'}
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

// newID mints a client-side id: randomUUID where the secure context allows
// it, else a prefixed random hex correlation, since plain HTTP over a LAN IP,
// a supported deployment, lacks the secure-context API.
function newID(prefix: string): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `${prefix}${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`
}

// newPendingID mints the correlation pairing an optimistic row with its reply.
const newPendingID = (): string => newID('p')

// mapLimit runs fn over items with at most limit in flight, answering in input
// order.
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const at = next++
      results[at] = await fn(items[at]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

// carriesFiles reports whether a drag payload holds files: session drags and
// text selections ride other types and keep their default handling.
function carriesFiles(ev: DragEvent): boolean {
  return Array.from(ev.dataTransfer.types).includes('Files')
}

// readInline renders one small text file as a fenced block with the filename
// prefixed above, answering null when there is no inline representation:
// binary-looking bytes or an unreadable file, so the caller uploads instead
// of landing garbage in the draft or losing the file outright.
async function readInline(file: File): Promise<string | null> {
  let text: string
  try {
    text = await file.text()
  } catch {
    return null // a refused read is not a refused attach, the upload decides
  }
  if (text.includes('\u0000')) return null
  return `\`${file.name}\`:\n\`\`\`\n${text.replace(/\n$/, '')}\n\`\`\``
}
