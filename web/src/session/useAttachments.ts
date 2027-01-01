import { useCallback, useRef, useState } from 'react'

import { describeError } from '../api/errors'
import { sessions as sessionAPI } from '../api/endpoints'

// inlineFileCapBytes bounds a text attachment's inlined body, anything
// larger uploads as an @path reference instead.
export const inlineFileCapBytes = 64 << 10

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
export const textAccept = `image/*,text/*,${textExts.map((ext) => `.${ext}`).join(',')}`

const textExtRe = new RegExp(`\\.(${textExts.join('|')})$`, 'i')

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
export interface UploadItem {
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

// newID mints a client-side id: randomUUID where the secure context allows
// it, else a prefixed random hex correlation, since plain HTTP over a LAN IP,
// a supported deployment, lacks the secure-context API.
function newID(prefix: string): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `${prefix}${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`
}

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

interface AttachmentsOptions {
  disabled: boolean
  // onLanded appends one settled group's references to the live draft
  onLanded: (references: string[]) => void
}

// useAttachments owns the attach path: uploads ride the picker, a paste and a
// drop alike, images and oversize files landing under swarm's state directory
// as an @<abs path> reference, small text files inlining as fenced blocks.
// Up to attachConcurrency files ride the wire at once, each chip tracking its
// own state, and each settled group lands through onLanded. A partial failure
// keeps the references that landed and names every file the run refused. A
// call arriving mid-batch queues behind the running group with its chip
// showing instead of dropping the payload: a paste is the one attach path
// with no gate to refuse it.
export function useAttachments(sessionId: string, { disabled, onLanded }: AttachmentsOptions) {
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
  const [error, setError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const setUpload = useCallback((id: string, status: UploadStatus, reference?: string) => {
    setUploads((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, status, reference: reference ?? item.reference } : item,
      ),
    )
  }, [])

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
      setError('')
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
          if (refs.length > 0) onLanded(refs)
          failures.push(
            ...outcomes.flatMap((outcome) =>
              'error' in outcome ? [{ name: outcome.name, error: outcome.error }] : [],
            ),
          )
          if (failures.length > 0) {
            // one refusal carries its reason, several name their files and
            // stay one readable line
            const names = failures.map((item) => item.name).join(', ')
            setError(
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
    [disabled, onLanded, uploadOne],
  )

  // removeUpload drops a queued chip before its turn. An in-flight upload keeps
  // running because the endpoint takes no abort signal, and a landed reference
  // is draft text now, so both stay read-only.
  const removeUpload = (id: string) => {
    removedUploads.current.add(id)
    setUploads((prev) => prev.filter((item) => item.id !== id))
  }

  // reset clears the chips, a sent prompt taking them with it.
  const reset = () => setUploads([])

  // isAttaching answers the synchronous flag: the picker, a paste and a drop
  // all reach attach before the state could re-render, so the submit gate
  // reads this in the same tick instead of an effect-mirrored copy.
  const isAttaching = useCallback(() => attachingRef.current, [])

  return { uploads, attaching, error, setError, attach, removeUpload, reset, fileRef, isAttaching }
}
