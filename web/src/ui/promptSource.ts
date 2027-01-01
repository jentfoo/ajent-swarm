import { completions, sessions } from '../api/endpoints'
import type { FileSuggestion } from '../api/types'

// PromptSource names where a prompt line will execute, so completion and
// recall can resolve the directory before the session exists: a live session
// serves its own working directory, a workspace path serves a session that has
// not launched yet (chain follow-ups and jobs).
export type PromptSource =
  { kind: 'session'; sessionId: string } | { kind: 'workspace'; workspace: string }

// sessionSource wraps a live session id, undefined for an unset one so a field
// with no target stays a plain textarea.
export function sessionSource(sessionId: string): PromptSource | undefined {
  return sessionId === '' ? undefined : { kind: 'session', sessionId }
}

// workspaceSource wraps a workspace path, undefined for an unset one so a field
// with no target stays a plain textarea.
export function workspaceSource(workspace: string): PromptSource | undefined {
  const trimmed = workspace.trim()
  return trimmed === '' ? undefined : { kind: 'workspace', workspace: trimmed }
}

// PromptRecall wires a prompt field's history search: items are the recall
// source newest first, accept places a chosen match into the field and returns
// the landed text, refresh re-reads the source so a later search sees what
// other surfaces submitted since mount. Hold one items reference until the
// contents change: an open search refilters any new reference and restarts at
// its newest hit. Absent, the editor reads the source's workspace recall
// itself.
export interface PromptRecall {
  items: readonly string[]
  accept: (text: string, current: string) => string
  refresh: () => void
}

// recallPage bounds one built-in recall read, matching the session composer's
// workspace mirror page.
const recallPage = 1500

// atMenuKey names one @ completion menu identity: the source plus token text.
export function atMenuKey(source: string, query: string): string {
  return `${source}\u0000${query}`
}

// clampedSelection folds a stashed selection onto the draft it applies to: an
// edit under an open search can shrink the text the selection names.
export function clampedSelection(held: { start: number; end: number }, length: number) {
  const start = Math.min(held.start, length)
  return { start, end: Math.min(Math.max(held.end, start), length) }
}

// fetchFiles answers one @-completion lookup against the source: a live
// session resolves its own cwd, a workspace path lists directly.
export function fetchFiles(
  sessionId: string | undefined,
  workspace: string | undefined,
  query: string,
  signal: AbortSignal,
): Promise<FileSuggestion[]> {
  const reply =
    sessionId !== undefined
      ? sessions.files(sessionId, query, signal)
      : completions.files(workspace ?? '', query, signal)
  return reply.then((res) => res.items ?? [])
}

// fetchRecallLines answers one recall listing against the source, newest
// first as the wire serves it.
export function fetchRecallLines(
  sessionId: string | undefined,
  workspace: string | undefined,
  signal: AbortSignal,
): Promise<string[]> {
  const reply =
    sessionId !== undefined
      ? sessions.recallLines(sessionId, '', recallPage, signal)
      : completions.recallLines(workspace ?? '', '', recallPage, signal)
  return reply.then((res) => (res.items ?? []).map((row) => row.text))
}
