import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  DragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  RefObject,
} from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'

import { useSwarm } from '../providers/swarm'
import { useWorkspace } from '../providers/workspace'
import SessionView from '../screens/SessionView'
import { ChildState, childEnded } from '../api/types'
import type { SessionStatus } from '../api/types'
import { useSessionNamer } from '../session/useSessionLabel'
import { MenuPopover } from '../ui/MenuPopover'
import { BoltIcon, CloseIcon } from '../ui/icons'
import { oneshotTitle } from '../session/OneshotBadge'
import { GroupDot } from '../ui/GroupDot'
import { groupColorStyle, groupMemberCounts } from '../ui/groups'
import { ListFilter } from '../ui/ListFilter'
import { matchesQuery, normalizeQuery } from '../ui/textMatch'
import { Toasts } from '../hooks/Toasts'
import { useGroupWrites } from '../hooks/useGroupWrites'
import { SessionContextMenu, useSessionMenu } from '../session/SessionContextMenu'
import { sessionDrag } from '../ui/dndContext'
import { useWorkspaceKeys } from './keys'
import type { Direction } from './keys'
import { ShortcutOverlay } from './ShortcutOverlay'
import { attentionKindLabels, isActionable } from './attention'
import type { AttentionItem, AttentionKind } from './attention'
import {
  activateTab,
  closeTab,
  findPane,
  moveTab,
  openTab,
  paneIds,
  setRatio,
  splitPane,
  tileFor,
} from './tileTree'
import type { TileNode, TilePane, SplitDirection } from './tileTree'

const resizeStep = 0.05

// DropHint names the hovered drop zone, group marks an Alt-held hover that
// groups instead of moving.
interface DropHint {
  paneId: string
  zone: string
  group: boolean
}

// reachableSession reports whether a pane can stream the session right now:
// connected (online) or active (reconnecting, e.g. just launched, or running).
// The shell's Tile button tiles exactly this set.
export function reachableSession(s: SessionStatus): boolean {
  return s.state === ChildState.Online || s.state === ChildState.Reconnecting || s.running
}

// takesGroup reports whether a session can anchor a group drop: listed and
// not ended, the switcher's canDrop rule, so an ended tab never takes one.
function takesGroup(s: SessionStatus | undefined): boolean {
  return s !== undefined && !childEnded(s.state)
}

// TileWorkspace treats sessions like windows in a tiling manager: a split
// tree with per-pane tab strips, drag-to-split and drag-to-reorder, full
// keyboard management. The tree persists in the layout profile, so reloads
// and mode switches never disturb the arrangement, ended sessions stay as
// tabs with their final state until closed. An explicit ?open= list (the
// Tile button's live set or a sessions-grid selection) retiles from scratch
// on every fresh navigation carrying it, while a plain visit restores
// whatever was arranged before. Closing the last pane hands the screen back
// to Sessions, where the next session is picked.

export default function TileWorkspace() {
  const { sessions, sessionsLoaded } = useSwarm()
  const { profile, setTileLayout, itemFor } = useWorkspace()
  const { begin, end } = sessionDrag
  // Alt-drop refusals report through their own stack like the rail's drops
  const { group: groupWrite, toasts } = useGroupWrites()
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const { tree, focusedPaneId } = profile.tile

  const [showShortcuts, setShowShortcuts] = useState(false)
  const [dropHint, setDropHint] = useState<DropHint | null>(null)
  const dragRef = useRef<{ sessionId: string; paneId: string } | null>(null)
  // Drop zones render only while a tab is in flight, so they never stand
  // between the pointer and the hosted views.
  const [dragging, setDragging] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  // Auto-tiling seeds once per mount: an empty layout tiles every reachable
  // session, while later closes keep their emptiness instead of re-seeding.
  const seededRef = useRef(false)
  // a mount that started with panes never auto-tiles after they all close
  const seenTreeRef = useRef(profile.tile.tree !== null)
  // the last explicit ?open= list applied, so one request tiles exactly once
  const openedRef = useRef<string | null>(null)

  const focused = useMemo(() => {
    const ids = paneIds(tree)
    if (ids.length === 0) return ''
    return focusedPaneId !== undefined && ids.includes(focusedPaneId) ? focusedPaneId : ids[0]
  }, [tree, focusedPaneId])

  // All closes funnel through commit, so tree emptying means the last pane
  // closed: hand off to Sessions for the next pick (the Tile button re-tiles
  // from there).
  const commit = useCallback(
    (next: TileNode | null, focus?: string) => {
      setTileLayout({ tree: next, focusedPaneId: focus })
      if (tree !== null && next === null) navigate('/sessions')
    },
    [navigate, setTileLayout, tree],
  )

  // Tiling from a request: an explicit ?open= list replaces the whole tree so
  // the Tile button and sessions-grid selections tile exactly what was asked,
  // even over a persisted arrangement. A request nothing resolves once the
  // roster has loaded is stale (an old bookmark, a restarted machine): it
  // drops instead of wedging the screen behind its param, and tile mode goes
  // through its normal empty state from there. Without one, an empty layout
  // seeds every reachable session once per mount, and a mount that had panes
  // never re-seeds once they close, so emptying the workspace stays possible.
  useEffect(() => {
    const open = searchParams.get('open')
    if (open !== null) {
      if (openedRef.current === open) return // this exact request already tiled
      const known = new Set(sessions.map((s) => s.sessionId))
      const ids = open
        .split(',')
        .map((id) => decodeURIComponent(id.trim()))
        .filter((id) => known.has(id))
      if (ids.length > 0) {
        openedRef.current = open
        setSearchParams({}, { replace: true }) // deep links clean up after tiling
        const next = tileFor(ids)
        setTileLayout({ tree: next, focusedPaneId: paneIds(next)[0] })
        return
      }
      if (!sessionsLoaded) return // wait for the sessions list to catch up
      setSearchParams({}, { replace: true }) // all stale: give up on the request
      // openedRef stays unset, so a re-navigation of this same stale list
      // retries the lookup instead of reading as an already-served request
      return
    }
    // no ?open= means no request is pending: re-arm the once guard so a
    // repeat navigation retiles even with an unchanged live set
    openedRef.current = null
    if (tree !== null) {
      seenTreeRef.current = true
      return
    }
    if (seenTreeRef.current || seededRef.current) return
    const ids = sessions.filter(reachableSession).map((s) => s.sessionId)
    if (ids.length === 0) return
    seededRef.current = true
    const next = tileFor(ids)
    // focus lands on the first pane: focusedPaneId is a pane id in the
    // persisted layout profile, not a session id
    setTileLayout({ tree: next, focusedPaneId: paneIds(next)[0] })
    // seeding runs once per mount, guards above keep later dep changes quiet
  }, [tree, sessions, sessionsLoaded, setTileLayout, setSearchParams, searchParams])

  const focusPane = useCallback((paneId: string) => commit(tree, paneId), [commit, tree])

  // activateInPane switches a pane to one of its existing tabs, focusing it
  const activateInPane = useCallback(
    (paneId: string, sessionId: string) => {
      if (!tree) return
      commit(activateTab(tree, paneId, sessionId), paneId)
    },
    [commit, tree],
  )

  const nameFor = useSessionNamer()

  // The next session nowhere open in the tree, for splits and pickers.
  const nextCandidate = useCallback((): string | null => {
    const open = new Set<string>()
    const walk = (node: TileNode | null) => {
      if (!node) return
      if (node.kind === 'pane') node.tabs.forEach((t) => open.add(t))
      else {
        walk(node.a)
        walk(node.b)
      }
    }
    walk(tree)
    return sessions.find((s) => !open.has(s.sessionId))?.sessionId ?? null
  }, [sessions, tree])

  const closeInPane = useCallback(
    (paneId: string, sessionId: string) => {
      if (!tree) return
      commit(closeTab(tree, paneId, sessionId), paneId)
    },
    [commit, tree],
  )

  // openSession places a session beside the others: as a tab in the chosen
  // pane, or split out into a fresh one. Sessions already open just activate.
  const openInTree = useCallback(
    (sessionId: string, paneId?: string, split?: boolean) => {
      if (!tree) {
        commit(openTab(null, sessionId))
        return
      }
      if (split && paneId) {
        const { tree: next, paneId: fresh } = splitPane(tree, paneId, 'row', sessionId, 'after')
        commit(next, fresh)
        return
      }
      commit(openTab(tree, sessionId, paneId), paneId)
    },
    [commit, tree],
  )

  const splitFocused = useCallback(
    (dir: SplitDirection) => {
      if (!tree) return
      const sessionId = nextCandidate()
      if (sessionId === null) return
      const { tree: next, paneId } = splitPane(tree, focused, dir, sessionId, 'after')
      commit(next, paneId)
    },
    [commit, focused, nextCandidate, tree],
  )

  const moveFocus = useCallback(
    (dir: Direction) => {
      const container = containerRef.current
      if (!container || !focused) return
      const current = container.querySelector<HTMLElement>(`[data-pane-id="${focused}"]`)
      if (!current) return
      const from = current.getBoundingClientRect()
      const horizontal = dir === 'left' || dir === 'right'
      let best: { id: string; gap: number } | null = null
      for (const el of container.querySelectorAll<HTMLElement>('[data-pane-id]')) {
        const id = el.dataset.paneId
        if (!id || id === focused) continue
        const to = el.getBoundingClientRect()
        const overlap = horizontal
          ? Math.min(from.bottom, to.bottom) - Math.max(from.top, to.top)
          : Math.min(from.right, to.right) - Math.max(from.left, to.left)
        if (overlap <= 0) continue
        const gap =
          dir === 'left'
            ? from.left - to.right
            : dir === 'right'
              ? to.left - from.right
              : dir === 'up'
                ? from.top - to.bottom
                : to.top - from.bottom
        if (gap < 0) continue
        if (best === null || gap < best.gap) best = { id, gap }
      }
      if (best) focusPane(best.id)
    },
    [focused, focusPane],
  )

  const resizeFocused = useCallback(
    (dir: Direction) => {
      if (!tree || !focused) return
      const want = dir === 'left' || dir === 'right' ? 'row' : 'column'
      // Walk to the focused pane recording the path, then take the nearest
      // split on the resize axis.
      const path: { node: TileNode & { kind: 'split' }; inA: boolean }[] = []
      const walk = (node: TileNode): boolean => {
        if (node.kind === 'pane') return node.id === focused
        const frame = { node, inA: true }
        path.push(frame)
        if (walk(node.a)) return true
        frame.inA = false
        if (walk(node.b)) return true
        path.pop()
        return false
      }
      if (!walk(tree)) return
      const hit = path.findLast((p) => p.node.dir === want)
      if (!hit) return
      const growing = (dir === 'right' || dir === 'down') === hit.inA
      commit(setRatio(tree, hit.node.id, hit.node.ratio + (growing ? resizeStep : -resizeStep)))
    },
    [commit, focused, tree],
  )

  useWorkspaceKeys({
    onSplitRight: () => splitFocused('row'),
    onSplitDown: () => splitFocused('column'),
    onFocusDirection: moveFocus,
    onResize: resizeFocused,
    onDigit: (position) => {
      const target = paneIds(tree)[position - 1]
      if (target) focusPane(target)
    },
    onShortcuts: () => setShowShortcuts(true),
  })

  // --- drag and drop ---

  const startDrag = (ev: DragEvent, sessionId: string, paneId: string) => {
    dragRef.current = { sessionId, paneId }
    ev.dataTransfer.setData('text/plain', sessionId) // Firefox drags need data
    // linkMove keeps the Alt-drop gesture available beside plain moves
    ev.dataTransfer.effectAllowed = 'linkMove'
    begin(sessionId) // cross-surface surfaces read the drag from the context
    setDragging(true)
  }

  const endDrag = useCallback(() => {
    dragRef.current = null
    setDropHint(null)
    setDragging(false)
    end()
  }, [end])

  const dropOnPane = (ev: DragEvent, paneId: string, zone: string) => {
    const drag = dragRef.current
    if (!drag || !tree) return endDrag()
    // Alt over a tab or the strip groups instead of moving: the target
    // anchors, the dragged session joins its group
    if (ev.altKey && (zone.startsWith('tab:') || zone === 'strip')) {
      const pane = findPane(tree, paneId)
      const target = zone.startsWith('tab:')
        ? pane?.tabs[Number(zone.slice(4))]
        : (pane?.tabs.find((id) => id === pane.active) ?? pane?.tabs[0])
      if (
        target !== undefined &&
        target !== drag.sessionId &&
        takesGroup(sessions.find((s) => s.sessionId === target))
      ) {
        groupWrite(target, [drag.sessionId])
      }
      return endDrag()
    }
    if (zone === 'strip' || zone.startsWith('tab:')) {
      const index = zone.startsWith('tab:') ? Number(zone.slice(4)) : Number.MAX_SAFE_INTEGER
      commit(moveTab(tree, drag.paneId, drag.sessionId, paneId, index), paneId)
      return endDrag()
    }
    // An edge drop splits the pane, moving the tab into the fresh half.
    const stripped = closeTab(tree, drag.paneId, drag.sessionId)
    if (!stripped) return endDrag() // the tree was that one tab: nothing to split
    if (!findPane(stripped, paneId)) return endDrag() // target left with the source
    const dir: SplitDirection = zone === 'left' || zone === 'right' ? 'row' : 'column'
    const where = zone === 'left' || zone === 'top' ? 'before' : 'after'
    const { tree: next, paneId: fresh } = splitPane(stripped, paneId, dir, drag.sessionId, where)
    commit(next, fresh)
    endDrag()
  }

  const allowDrop = (ev: DragEvent, paneId: string, zone: string) => {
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
  }

  const resizeSplit = useCallback(
    (splitId: string, ratio: number) => {
      if (tree) commit(setRatio(tree, splitId, ratio))
    },
    [commit, tree],
  )

  const someReachable = sessions.some(reachableSession)
  return (
    <div className="workspace tile-workspace" ref={containerRef}>
      {tree === null ? (
        // the empty state carries its own next actions: an existing session
        // through the picker, or the Sessions screen to launch one
        <div className="tile-empty">
          <p className="muted">No panes open.</p>
          {sessionsLoaded && !someReachable && <span>No live sessions to open.</span>}
          {sessions.length > 0 && (
            <SessionPicker
              nameFor={nameFor}
              onOpen={(sessionId) => openInTree(sessionId)}
              label="Open a session"
              ariaLabel="Open a session"
              title="Open a session in this workspace"
              allowSplit={false}
            />
          )}
          <Link to="/sessions" className="btn">
            Open Sessions
          </Link>
        </div>
      ) : (
        <NodeView
          node={tree}
          focused={focused}
          dragging={dragging}
          dropHint={dropHint}
          itemFor={itemFor}
          nameFor={nameFor}
          onFocusPane={focusPane}
          onActivateTab={activateInPane}
          onCloseTab={closeInPane}
          onOpenSession={openInTree}
          onStartDrag={startDrag}
          onDropZone={dropOnPane}
          onAllowDrop={allowDrop}
          onDragEnd={endDrag}
          onResizeSplit={resizeSplit}
        />
      )}
      {showShortcuts && <ShortcutOverlay mode="tile" onClose={() => setShowShortcuts(false)} />}
      <Toasts {...toasts} />
    </div>
  )
}

interface NodeProps {
  node: TileNode
  focused: string
  dragging: boolean
  dropHint: DropHint | null
  itemFor: (sessionId: string) => AttentionItem | undefined
  nameFor: (sessionId: string) => string
  onFocusPane: (paneId: string) => void
  onActivateTab: (paneId: string, sessionId: string) => void
  onCloseTab: (paneId: string, sessionId: string) => void
  onOpenSession: (sessionId: string, paneId?: string, split?: boolean) => void
  onStartDrag: (ev: DragEvent, sessionId: string, paneId: string) => void
  onDropZone: (ev: DragEvent, paneId: string, zone: string) => void
  onAllowDrop: (ev: DragEvent, paneId: string, zone: string) => void
  onDragEnd: () => void
  onResizeSplit: (splitId: string, ratio: number) => void
}

// NodeView renders one split or pane, splits lay their children out along the
// direction with the ratio on the first child.
function NodeView(props: NodeProps) {
  const { node } = props
  if (node.kind === 'pane') {
    return <PaneView {...props} pane={node} />
  }
  const style = { flex: `0 0 calc(${node.ratio * 100}% - 3px)` }
  return (
    <div className={`tile-split ${node.dir === 'row' ? 'split-row' : 'split-column'}`}>
      <div className="tile-cell" style={style}>
        <NodeView {...props} node={node.a} />
      </div>
      <Divider dir={node.dir} splitId={node.id} onResize={props.onResizeSplit} />
      <div className="tile-cell" style={{ flex: 1 }}>
        <NodeView {...props} node={node.b} />
      </div>
    </div>
  )
}

// Divider drags to resize its split: the pointer position within the split's
// box becomes the ratio. One pointer owns the gesture, a second contact
// never adopts the drag or its capture and only the owner's release ends it.
// The gesture rides pointer capture on the divider itself instead of window
// listeners, so a release, a pointercancel (a browser or system gesture
// stealing the pointer) or this node unmounting mid-drag can never leave a
// resize behind that later pointer movement keeps feeding.
// Moves coalesce into one commit per animation frame, so a drag re-renders
// the tile tree at display rate instead of once per pointermove.
function Divider({
  dir,
  splitId,
  onResize,
}: {
  dir: SplitDirection
  splitId: string
  onResize: (splitId: string, ratio: number) => void
}) {
  // null while idle, the box is fixed at drag start and the latest pointer
  // position rides along, one frame per paint commits it
  const dragRef = useRef<{ pointerId: number; rect: DOMRect; x: number; y: number } | null>(null)
  // the frame carrying the pending commit, null when nothing is pending
  const frameRef = useRef<number | null>(null)

  const commitRatio = () => {
    frameRef.current = null
    const drag = dragRef.current
    if (!drag) return
    const ratio =
      dir === 'row'
        ? (drag.x - drag.rect.left) / drag.rect.width
        : (drag.y - drag.rect.top) / drag.rect.height
    onResize(splitId, ratio)
  }

  const onPointerDown = (ev: ReactPointerEvent<HTMLDivElement>) => {
    // only a primary contact starts a resize, and a live one never adopts
    // another pointer: the owner's release must stay the ending
    if (!ev.isPrimary || dragRef.current !== null) return
    const box = ev.currentTarget.parentElement
    if (!box) return
    ev.preventDefault()
    ev.currentTarget.setPointerCapture(ev.pointerId)
    dragRef.current = {
      pointerId: ev.pointerId,
      rect: box.getBoundingClientRect(),
      x: ev.clientX,
      y: ev.clientY,
    }
  }

  const onPointerMove = (ev: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== ev.pointerId) return // another pointer's noise
    drag.x = ev.clientX
    drag.y = ev.clientY
    if (frameRef.current === null) frameRef.current = requestAnimationFrame(commitRatio)
  }

  // a release, a cancel and a lost capture all end the drag exactly alike:
  // the ratio stays wherever the last applied move put it
  const endDrag = (ev: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== ev.pointerId) return
    if (frameRef.current === null) {
      dragRef.current = null // no move pending: the last frame landed
      return
    }
    cancelAnimationFrame(frameRef.current)
    commitRatio() // the ending lands the final ratio now, not a frame later
    dragRef.current = null
  }

  // a pending frame re-arms on every render, so it always commits against the
  // freshest tree; the always-registered cleanup keeps one from ever firing
  // after this divider unmounts mid-gesture
  useLayoutEffect(() => {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current)
      frameRef.current = requestAnimationFrame(commitRatio)
    }
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
    }
  })

  return (
    <div
      className={`tile-divider ${dir === 'row' ? 'v' : 'h'}`}
      role="separator"
      aria-orientation={dir === 'row' ? 'vertical' : 'horizontal'}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
    />
  )
}

// PaneView is one pane: its tab strip above a hosted SessionView, with an
// add-session picker, drop zones for tabs (strip) and edges (split), and a
// right-click menu over the tabs.
function PaneView({
  pane,
  focused,
  dragging,
  dropHint,
  itemFor,
  nameFor,
  onFocusPane,
  onActivateTab,
  onCloseTab,
  onOpenSession,
  onStartDrag,
  onDropZone,
  onAllowDrop,
  onDragEnd,
}: NodeProps & { pane: TilePane }) {
  const isFocused = pane.id === focused
  const hint = dropHint?.paneId === pane.id ? dropHint.zone : null
  // an Alt-held hover marks its target tab as a group drop
  const groupHint = dropHint?.paneId === pane.id ? dropHint.group : false
  // a tab's group facts lead from its listing row (every group write refreshes
  // it first) with the digest standing in while it lags; the same roster feeds
  // the counts an unnamed dot reports
  const { sessions } = useSwarm()
  const listed = useMemo(() => new Map(sessions.map((s) => [s.sessionId, s])), [sessions])
  const groupCounts = useMemo(() => groupMemberCounts(sessions), [sessions])
  const { menu, openSessionMenu, closeSessionMenu } = useSessionMenu()
  // the dot opens the shared group editor through the provider's draft
  const { setGroupDraft } = useWorkspace()
  // ids tie each tab to the pane body it selects, pane ids are unique in the
  // tree, so twin panes holding one session never collide
  const panelId = `tile-panel-${pane.id}`
  const tabIdFor = (sessionId: string) => `tile-tab-${pane.id}-${sessionId}`

  // A tab badges while its attention rises and it is not the focused view.
  const badgeFor = (sessionId: string): AttentionKind | null => {
    const item = itemFor(sessionId)
    if (item === undefined || !isActionable(item.kind)) return null
    if (isFocused && pane.active === sessionId) return null
    return item.kind
  }

  // The strip's keyboard machine: plain arrows walk the tabs (wrapping),
  // Home/End jump, Enter/Space activate the focused tab through the same
  // commit path a click takes. The active tab holds the strip's tab stop, so
  // arrows move DOM focus without selecting: activation stays a deliberate key.
  const onTabKeys = (ev: ReactKeyboardEvent<HTMLDivElement>) => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return // chords stay with the workspace
    const strip = ev.currentTarget
    const tabs = [...strip.querySelectorAll<HTMLElement>('[role="tab"]')]
    const at = tabs.findIndex((tab) => tab === ev.target)
    if (at < 0) return // inner controls, the close button, keep their own keys
    let to: number
    switch (ev.key) {
      case 'ArrowLeft':
        to = (at - 1 + tabs.length) % tabs.length
        break
      case 'ArrowRight':
        to = (at + 1) % tabs.length
        break
      case 'Home':
        to = 0
        break
      case 'End':
        to = tabs.length - 1
        break
      case 'Enter':
      case ' ':
        ev.preventDefault() // stands page scroll and any global binding down
        onActivateTab(pane.id, pane.tabs[at])
        return
      default:
        return
    }
    ev.preventDefault()
    tabs[to]?.focus()
  }

  const drop = (zone: string) => (ev: DragEvent) => {
    ev.preventDefault()
    ev.stopPropagation()
    onDropZone(ev, pane.id, zone)
  }

  return (
    <div
      className={`tile-pane ${isFocused ? 'focused' : ''}`}
      data-pane-id={pane.id}
      onPointerDown={() => onFocusPane(pane.id)}
    >
      <div
        className="tile-tabs"
        onDragOver={(ev) => onAllowDrop(ev, pane.id, 'strip')}
        onDrop={drop('strip')}
      >
        {/* the tablist wraps only the tabs: the picker stays outside the role
            so it reads as its own control, not a stray tablist child */}
        <div
          className="tile-tablist"
          role="tablist"
          aria-label="Session tabs"
          onKeyDown={onTabKeys}
        >
          {pane.tabs.map((sessionId, index) => {
            const badge = badgeFor(sessionId)
            const selected = pane.active === sessionId
            const item = itemFor(sessionId)
            const listedRow = listed.get(sessionId)
            const groupId = listedRow?.groupId ?? item?.groupId
            // a grouped hover highlights the whole target tab and the move caret
            // stands down while Alt holds; an ended tab takes no group drop
            const groupTarget =
              groupHint &&
              takesGroup(listedRow) &&
              (hint === `tab:${index}` || (hint === 'strip' && selected))
            return (
              <div
                key={sessionId}
                role="tab"
                id={tabIdFor(sessionId)}
                aria-selected={selected}
                aria-controls={panelId}
                tabIndex={selected ? 0 : -1}
                className={`tile-tab ${selected ? 'active' : ''} ${groupId !== undefined ? 'grouped' : ''} ${
                  !groupHint && hint === `tab:${index}` ? 'drop-before' : ''
                } ${groupTarget ? 'group-target' : ''}`}
                style={groupColorStyle(groupId, listedRow?.groupColor ?? item?.groupColor)}
                draggable
                onDragStart={(ev) => onStartDrag(ev, sessionId, pane.id)}
                onDragEnd={onDragEnd}
                onDragOver={(ev) => onAllowDrop(ev, pane.id, `tab:${index}`)}
                onDrop={drop(`tab:${index}`)}
                // activation focuses the pane through its commit too
                onClick={() => onActivateTab(pane.id, sessionId)}
                onContextMenu={(ev) => openSessionMenu(ev, sessionId)}
                title={nameFor(sessionId)}
              >
                {groupId !== undefined && (
                  <GroupDot
                    name={listedRow?.groupName ?? item?.groupName}
                    members={groupCounts.get(groupId) ?? 1}
                    onOpen={() => setGroupDraft({ sessionId })}
                  />
                )}
                {badge !== null && (
                  <span className={`tab-badge ${badge}`} aria-label={attentionKindLabels[badge]} />
                )}
                {/* the glyph alone fits the tab */}
                {listedRow?.oneshot === true && (
                  <span
                    className="tab-oneshot"
                    role="img"
                    aria-label="one-shot"
                    title={oneshotTitle}
                  >
                    <BoltIcon size={12} />
                  </span>
                )}
                <span className="tab-name">{nameFor(sessionId)}</span>
                <button
                  type="button"
                  className="tab-close icon-btn"
                  aria-label={`Close ${nameFor(sessionId)}`}
                  onClick={(ev) => {
                    ev.stopPropagation()
                    onCloseTab(pane.id, sessionId)
                  }}
                >
                  <CloseIcon />
                </button>
              </div>
            )
          })}
        </div>
        <span className="tile-add">
          <SessionPicker
            nameFor={nameFor}
            onOpen={(sessionId, split) => onOpenSession(sessionId, pane.id, split)}
            label="+"
            ariaLabel="Add a session to this pane"
            title="Open a session in this pane"
          />
        </span>
      </div>

      <SessionContextMenu menu={menu} onClose={closeSessionMenu} />

      {dragging &&
        (['top', 'bottom', 'left', 'right'] as const).map((zone) => (
          <div
            key={zone}
            className={`drop-edge ${zone} ${hint === zone ? 'hinted' : ''}`}
            onDragOver={(ev) => onAllowDrop(ev, pane.id, zone)}
            onDrop={drop(zone)}
          />
        ))}

      <div
        className="tile-body"
        role="tabpanel"
        id={panelId}
        aria-labelledby={tabIdFor(pane.active)}
      >
        {/* focus follows the focused pane: dialogs take the caret there while
            background sessions surface them through attention
            (dialog-focus-policy.md), and only the focused pane's stream
            answers Escape with an interrupt */}
        <SessionView sessionId={pane.active} focused={isFocused} />
      </div>
    </div>
  )
}

// SessionPicker is the session-opening menu over one trigger button: every
// known session opens through it (a second control splits it into its own
// pane when the surface has panes to split), so several sessions stream side
// by side without touching the keyboard. The pane strip keeps the compact +
// trigger, the empty workspace a labeled one. The menu portals through
// MenuPopover, so a short pane's overflow clipping cannot cut it off, and a
// filter row narrows the rows locally.
function SessionPicker({
  nameFor,
  onOpen,
  label,
  ariaLabel,
  title,
  allowSplit = true,
}: {
  nameFor: (sessionId: string) => string
  onOpen: (sessionId: string, split?: boolean) => void
  label: string
  ariaLabel: string
  title?: string
  allowSplit?: boolean
}) {
  const { sessions } = useSwarm()
  const [open, setOpen] = useState(false)
  const addRef = useRef<HTMLButtonElement>(null)
  // Connected or active first, then the rest, each keeps its listing order.
  const ordered = useMemo(() => {
    const live = sessions.filter(reachableSession)
    const rest = sessions.filter((s) => !reachableSession(s))
    return [...live, ...rest]
  }, [sessions])

  const empty = ordered.length === 0
  const pick = (sessionId: string, split?: boolean) => {
    setOpen(false)
    onOpen(sessionId, split)
  }

  return (
    <>
      <button
        type="button"
        ref={addRef}
        aria-label={ariaLabel}
        title={title ?? ariaLabel}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {label}
      </button>
      {open &&
        (empty ? (
          <MenuPopover
            anchorRef={addRef}
            align="right"
            className="tile-menu muted"
            onClose={() => setOpen(false)}
          >
            No sessions known.
          </MenuPopover>
        ) : (
          <PickerMenu
            anchorRef={addRef}
            ordered={ordered}
            nameFor={nameFor}
            onOpen={pick}
            allowSplit={allowSplit}
            onClose={() => setOpen(false)}
          />
        ))}
    </>
  )
}

// PickerMenu is the open picker's layer: the model menu's filter pattern over
// the live-before-ended rows, the filter riding the header slot outside the
// menu role. Mounted fresh per open, so every visit starts with a blank query.
function PickerMenu({
  anchorRef,
  ordered,
  nameFor,
  onOpen,
  allowSplit,
  onClose,
}: {
  anchorRef: RefObject<HTMLButtonElement | null>
  ordered: SessionStatus[]
  nameFor: (sessionId: string) => string
  onOpen: (sessionId: string, split?: boolean) => void
  allowSplit: boolean
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const q = normalizeQuery(query)
  // display name and workspace, the facts a picker row carries; the session
  // id rides along for unnamed sessions
  const visible = useMemo(
    () => ordered.filter((s) => matchesQuery(q, nameFor(s.sessionId), s.sessionId, s.workspace)),
    [ordered, q, nameFor],
  )

  return (
    <MenuPopover
      anchorRef={anchorRef}
      align="right"
      className="tile-menu"
      role="menu"
      aria-label="Sessions"
      header={
        <div className="menu-filter-row">
          <ListFilter label="Filter sessions" value={query} onChange={setQuery} autoFocus />
        </div>
      }
      onClose={onClose}
    >
      {visible.length === 0 ? (
        <span className="muted menu-empty">No sessions match.</span>
      ) : (
        visible.map((s) => (
          <div key={s.sessionId} className="tile-menu-row">
            <button
              type="button"
              role="menuitem"
              title={nameFor(s.sessionId)}
              onClick={() => onOpen(s.sessionId)}
            >
              {nameFor(s.sessionId)}
            </button>
            {allowSplit && (
              <button
                type="button"
                className="tile-menu-split"
                aria-label={`Split pane with ${nameFor(s.sessionId)}`}
                title="Open in a new split beside this pane"
                onClick={() => onOpen(s.sessionId, true)}
              >
                ⊞
              </button>
            )}
          </div>
        ))
      )}
    </MenuPopover>
  )
}
