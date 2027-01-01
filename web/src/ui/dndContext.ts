import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import type { DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent } from 'react'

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
interface DraggedSessions {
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

// innerControl reports whether a press landed on one of the row's own
// controls, which keep their native gesture under every modifier. `includeLinks`
// serves surfaces where a link press is a selection, not a navigation.
export function innerControl(
  ev: ReactMouseEvent<Element>,
  opts?: { includeLinks?: boolean },
): boolean {
  const el = ev.target as Element | null
  // a portal (the rename editor) bubbles through the React tree but not the
  // DOM, so its presses never count as row-body gestures
  if (el === null || !ev.currentTarget.contains(el)) return true
  const controls =
    opts?.includeLinks === true
      ? 'a, button, input, select, textarea, label, [role="button"]'
      : 'button, input, select, textarea, label, [role="button"]'
  const control = el.closest(controls)
  return control !== null && control !== ev.currentTarget
}

// startSessionDrag publishes one row drag into the shared store: Firefox
// drags need data, the effect announces a group-target drop, and a grab on a
// picked row carries the whole selection with it.
export function startSessionDrag(
  ev: ReactDragEvent<HTMLElement>,
  sessionId: string,
  carried?: readonly string[],
): void {
  ev.dataTransfer.setData('text/plain', sessionId) // Firefox drags need data
  ev.dataTransfer.effectAllowed = 'link'
  sessionDrag.begin(sessionId, carried)
}

// useGroupDropTarget owns one surface's group-drop highlight and handling:
// the over state, the preventDefault and dropEffect that license the drop,
// the child-control containment check on leave, and ending the shared drag
// after a landed drop. `enabled` is the surface's droppable rule, `anchorId`
// the dropped-on row (undefined never enables). The props spread onto the
// drop surface.
export function useGroupDropTarget(
  anchorId: string | undefined,
  opts: {
    enabled: boolean
    onDropped: (anchorId: string, ids: readonly string[]) => void
  },
): {
  over: boolean
  dragOverProps: {
    onDragOver: (ev: ReactDragEvent<HTMLElement>) => void
  }
  dragLeaveProps: {
    onDragLeave: (ev: ReactDragEvent<HTMLElement>) => void
  }
  dropProps: {
    onDrop: (ev: ReactDragEvent<HTMLElement>) => void
  }
  // clears the highlight, a drag ending elsewhere leaves no stale target wash
  reset: () => void
} {
  // the drag this row last saw move over it; `over` derives from it, so a
  // drag ending elsewhere (an Esc cancel, a release off this row) reads as
  // gone the moment the shared store clears, never a stale highlight
  const [hoverDrag, setHoverDrag] = useState<DraggedSessions | null>(null)
  const { dragging } = useSessionDrag()
  const over = hoverDrag !== null && dragging !== null && hoverDrag === dragging

  const dragOverProps = useMemo(
    () => ({
      onDragOver: (ev: ReactDragEvent<HTMLElement>) => {
        if (!opts.enabled || dragging === null) return
        ev.preventDefault()
        ev.dataTransfer.dropEffect = 'link'
        setHoverDrag(dragging)
      },
    }),
    [opts.enabled, dragging],
  )

  const dragLeaveProps = useMemo(
    () => ({
      onDragLeave: (ev: ReactDragEvent<HTMLElement>) => {
        // leaving for a child control is not leaving the row, the highlight
        // holds while the pointer crosses inner buttons
        if (over && !ev.currentTarget.contains(ev.relatedTarget as Node)) setHoverDrag(null)
      },
    }),
    [over],
  )

  const dropProps = useMemo(
    () => ({
      onDrop: (ev: ReactDragEvent<HTMLElement>) => {
        if (!opts.enabled || dragging === null || anchorId === undefined) return
        ev.preventDefault()
        // the dropped-on row anchors; a carried selection moves whole into
        // its group, every named session leaving its former group behind
        opts.onDropped(
          anchorId,
          dragging.ids.filter((id) => id !== anchorId),
        )
        setHoverDrag(null)
        sessionDrag.end()
      },
    }),
    [opts, dragging, anchorId],
  )

  // clears the highlight, a drag ending elsewhere leaves no stale target wash
  const reset = useCallback(() => setHoverDrag(null), [])
  return { over, dragOverProps, dragLeaveProps, dropProps, reset }
}
