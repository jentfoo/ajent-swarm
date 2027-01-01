import { useCallback, useEffect, useRef, useState } from 'react'
import type { DragEvent } from 'react'

import { useGroupWrites } from '../hooks/useGroupWrites'
import { sessionDrag } from '../ui/dndContext'
import { closeTab, findPane, moveTab, splitPane } from '../state/tileTree'
import type { SessionStatus } from '../api/types'
import type { TileNode } from '../state/tileTree'
import { takesGroup } from './TileTabStrip'

// DropHint names the hovered drop zone, group marks an Alt-held hover that
// would group instead of move.
export interface DropHint {
  paneId: string
  zone: string
  group: boolean
}

interface TileDndOptions {
  treeRef: { current: TileNode | null }
  sessionsRef: { current: SessionStatus[] }
  commit: (next: TileNode | null, focus?: string) => void
}

// useTileDnd owns the tile workspace's drag glue: tab drags carry their
// source through the shared drag context, hovers track one drop hint, an
// Alt-held drop over a tab or strip groups instead of moving, and an edge
// drop splits the target pane. Returns the handlers the panes wire up.
export function useTileDnd({ treeRef, sessionsRef, commit }: TileDndOptions) {
  const { begin, end } = sessionDrag
  // Alt-drop refusals report through their own stack like the rail's drops
  const { group: groupWrite, toasts } = useGroupWrites()
  const dragRef = useRef<{ sessionId: string; paneId: string } | null>(null)
  // Drop zones render only while a tab is in flight, so they never stand
  // between the pointer and the hosted views.
  const [dragging, setDragging] = useState(false)
  const [dropHint, setDropHint] = useState<DropHint | null>(null)

  const startDrag = useCallback(
    (ev: DragEvent, sessionId: string, paneId: string) => {
      dragRef.current = { sessionId, paneId }
      ev.dataTransfer.setData('text/plain', sessionId) // Firefox drags need data
      // linkMove keeps the Alt-drop gesture available beside plain moves
      ev.dataTransfer.effectAllowed = 'linkMove'
      begin(sessionId) // cross-surface surfaces read the drag from the context
      setDragging(true)
    },
    [begin],
  )

  const endDrag = useCallback(() => {
    dragRef.current = null
    setDropHint(null)
    setDragging(false)
    end()
  }, [end])

  // a pane unmounting mid-drag must not leave every surface highlighting targets
  useEffect(
    () => () => {
      if (dragRef.current !== null) end()
    },
    [end],
  )

  const dropOnPane = useCallback(
    (ev: DragEvent, paneId: string, zone: string) => {
      const drag = dragRef.current
      const current = treeRef.current
      if (!drag || !current) return endDrag()
      // Alt over a tab or the strip groups instead of moving: the target
      // anchors, the dragged session joins its group
      if (ev.altKey && (zone.startsWith('tab:') || zone === 'strip')) {
        const pane = findPane(current, paneId)
        const target = zone.startsWith('tab:')
          ? pane?.tabs[Number(zone.slice(4))]
          : (pane?.tabs.find((id) => id === pane.active) ?? pane?.tabs[0])
        if (
          target !== undefined &&
          target !== drag.sessionId &&
          takesGroup(sessionsRef.current.find((s) => s.sessionId === target))
        ) {
          groupWrite(target, [drag.sessionId])
        }
        return endDrag()
      }
      if (zone === 'strip' || zone.startsWith('tab:')) {
        const index = zone.startsWith('tab:') ? Number(zone.slice(4)) : Number.MAX_SAFE_INTEGER
        commit(moveTab(current, drag.paneId, drag.sessionId, paneId, index), paneId)
        return endDrag()
      }
      // An edge drop splits the pane, moving the tab into the fresh half.
      const stripped = closeTab(current, drag.paneId, drag.sessionId)
      if (!stripped) return endDrag() // the tree was that one tab: nothing to split
      if (!findPane(stripped, paneId)) return endDrag() // target left with the source
      const dir = zone === 'left' || zone === 'right' ? 'row' : 'column'
      const where = zone === 'left' || zone === 'top' ? 'before' : 'after'
      const { tree: next, paneId: fresh } = splitPane(stripped, paneId, dir, drag.sessionId, where)
      commit(next, fresh)
      endDrag()
    },
    [treeRef, sessionsRef, groupWrite, commit, endDrag],
  )

  const allowDrop = useCallback((ev: DragEvent, paneId: string, zone: string) => {
    ev.preventDefault()
    ev.stopPropagation()
    if (ev.altKey && (zone.startsWith('tab:') || zone === 'strip')) {
      ev.dataTransfer.dropEffect = 'link'
    }
    setDropHint((prev) =>
      prev?.paneId === paneId && prev.zone === zone && prev.group === ev.altKey
        ? prev
        : { paneId, zone, group: ev.altKey },
    )
  }, [])

  return { dragging, dropHint, toasts, startDrag, endDrag, dropOnPane, allowDrop }
}
