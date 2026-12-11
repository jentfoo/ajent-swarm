import { useSyncExternalStore } from 'react'

// One module-level drag store for cross-surface session drags: the tile
// workspace, the focus rail and the sessions grid publish into it, every
// surface highlights its group targets from it and the composer keeps file
// attaches quiet while one flies. No state library, no DOM globals, no
// provider: a module singleton survives module-boundary quirks and every drag
// ends through end() so no surface holds a stale session id.
let dragging: DraggedSessions | null = null
const listeners = new Set<() => void>()

function emit() {
  for (const notify of listeners) notify()
}

// DraggedSessions is one in-flight drag: lead names the grabbed row and ids
// every session it carries, lead included, so a grab on a selected row moves
// the whole selection.
export interface DraggedSessions {
  lead: string
  ids: readonly string[]
}

// sessionDrag mutates the store: begin names the grabbed row plus whatever it
// carries (a selection), end clears it whatever gesture owned the drag.
export const sessionDrag = {
  begin(lead: string, carried?: readonly string[]) {
    // twins collapse to one id per session and the lead leads even when the
    // caller's list omits or reorders it
    dragging = { lead, ids: [...new Set([lead, ...(carried ?? [])])] }
    emit()
  },
  end() {
    dragging = null
    emit()
  },
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify)
  return () => listeners.delete(notify)
}

// resetSessionDrag clears the store, only tests need this for isolation.
export function resetSessionDrag(): void {
  dragging = null
  emit()
}

// useSessionDrag exposes the live drag, null while idle. A surface refuses a
// drop on the lead row and offers every other row as a group target.
export function useSessionDrag(): { dragging: DraggedSessions | null } {
  const current = useSyncExternalStore(
    subscribe,
    () => dragging,
    () => null,
  )
  return { dragging: current }
}
