import { memo, useCallback, useMemo, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'

import { useSwarm } from '../providers/swarm'
import { useLayoutProfile } from '../state/layoutProfile'
import { useLatest } from '../hooks/primitives/useLatest'
import SessionView from '../session/SessionView'
import { SessionPicker } from '../session/SessionPicker'
import { useSessionNamer } from '../hooks/useSessionLabel'
import { Toasts } from '../ui/Toasts'
import { useWorkspaceKeys } from './keys'
import type { Direction } from './keys'
import { ShortcutOverlay } from './ShortcutOverlay'
import { reachableSession } from '../state/chainable'
import { activateTab, closeTab, openTab, paneIds, setRatio, splitPane } from '../state/tileTree'
import type { TileNode, TilePane, SplitDirection } from '../state/tileTree'
import { useTileSeeding } from './useTileSeeding'
import { useTileDnd } from './useTileDnd'
import type { DropHint } from './useTileDnd'
import { TileDivider } from './TileDivider'
import { TileTabStrip } from './TileTabStrip'

const resizeStep = 0.05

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
  const { profile, setTileLayout } = useLayoutProfile()
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const { tree, focusedPaneId } = profile.tile

  const [showShortcuts, setShowShortcuts] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  const focused = useMemo(() => {
    const ids = paneIds(tree)
    if (ids.length === 0) return ''
    return focusedPaneId !== undefined && ids.includes(focusedPaneId) ? focusedPaneId : ids[0]
  }, [tree, focusedPaneId])

  // the tree the callbacks read, so they stay stable while the panes move
  // and a divider drag re-renders only the resized cells
  const treeRef = useLatest(tree)
  const sessionsRef = useLatest(sessions)
  const focusedRef = useLatest(focused)

  // All closes funnel through commit, so tree emptying means the last pane
  // closed: hand off to Sessions for the next pick (the Tile button re-tiles
  // from there).
  const commit = useCallback(
    (next: TileNode | null, focus?: string) => {
      setTileLayout({ tree: next, focusedPaneId: focus })
      if (treeRef.current !== null && next === null) navigate('/sessions')
    },
    [navigate, setTileLayout, treeRef],
  )

  useTileSeeding({
    sessions,
    sessionsLoaded,
    tree,
    searchParams,
    setSearchParams,
    setTileLayout,
  })

  const { dragging, dropHint, toasts, startDrag, endDrag, dropOnPane, allowDrop } = useTileDnd({
    treeRef,
    sessionsRef,
    commit,
  })
  const focusPane = useCallback(
    (paneId: string) => commit(treeRef.current, paneId),
    [commit, treeRef],
  )

  // activateInPane switches a pane to one of its existing tabs, focusing it
  const activateInPane = useCallback(
    (paneId: string, sessionId: string) => {
      if (!treeRef.current) return
      commit(activateTab(treeRef.current, paneId, sessionId), paneId)
    },
    [commit, treeRef],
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
    walk(treeRef.current)
    return sessionsRef.current.find((s) => !open.has(s.sessionId))?.sessionId ?? null
  }, [treeRef, sessionsRef])

  const closeInPane = useCallback(
    (paneId: string, sessionId: string) => {
      if (!treeRef.current) return
      commit(closeTab(treeRef.current, paneId, sessionId), paneId)
    },
    [commit, treeRef],
  )

  // openSession places a session beside the others: as a tab in the chosen
  // pane, or split out into a fresh one. Sessions already open just activate.
  const openInTree = useCallback(
    (sessionId: string, paneId?: string, split?: boolean) => {
      const current = treeRef.current
      if (!current) {
        commit(openTab(null, sessionId))
        return
      }
      if (split && paneId) {
        const { tree: next, paneId: fresh } = splitPane(current, paneId, 'row', sessionId, 'after')
        commit(next, fresh)
        return
      }
      commit(openTab(current, sessionId, paneId), paneId)
    },
    [commit, treeRef],
  )

  const splitFocused = useCallback(
    (dir: SplitDirection) => {
      const current = treeRef.current
      if (!current) return
      const sessionId = nextCandidate()
      if (sessionId === null) return
      const { tree: next, paneId } = splitPane(current, focusedRef.current, dir, sessionId, 'after')
      commit(next, paneId)
    },
    [commit, nextCandidate, focusedRef, treeRef],
  )

  const moveFocus = useCallback(
    (dir: Direction) => {
      const container = containerRef.current
      const current = focusedRef.current
      if (!container || !current) return
      const from = container.querySelector<HTMLElement>(`[data-pane-id="${current}"]`)
      if (!from) return
      const fromBox = from.getBoundingClientRect()
      const horizontal = dir === 'left' || dir === 'right'
      let best: { id: string; gap: number } | null = null
      for (const el of container.querySelectorAll<HTMLElement>('[data-pane-id]')) {
        const id = el.dataset.paneId
        if (!id || id === current) continue
        const to = el.getBoundingClientRect()
        const overlap = horizontal
          ? Math.min(fromBox.bottom, to.bottom) - Math.max(fromBox.top, to.top)
          : Math.min(fromBox.right, to.right) - Math.max(fromBox.left, to.left)
        if (overlap <= 0) continue
        const gap =
          dir === 'left'
            ? fromBox.left - to.right
            : dir === 'right'
              ? to.left - fromBox.right
              : dir === 'up'
                ? fromBox.top - to.bottom
                : to.top - fromBox.bottom
        if (gap < 0) continue
        if (best === null || gap < best.gap) best = { id, gap }
      }
      if (best) focusPane(best.id)
    },
    [focusedRef, focusPane],
  )

  const resizeFocused = useCallback(
    (dir: Direction) => {
      const current = treeRef.current
      const pane = focusedRef.current
      if (!current || !pane) return
      const want = dir === 'left' || dir === 'right' ? 'row' : 'column'
      // Walk to the focused pane recording the path, then take the nearest
      // split on the resize axis.
      const path: { node: TileNode & { kind: 'split' }; inA: boolean }[] = []
      const walk = (node: TileNode): boolean => {
        if (node.kind === 'pane') return node.id === pane
        const frame = { node, inA: true }
        path.push(frame)
        if (walk(node.a)) return true
        frame.inA = false
        if (walk(node.b)) return true
        path.pop()
        return false
      }
      if (!walk(current)) return
      const hit = path.findLast((p) => p.node.dir === want)
      if (!hit) return
      const growing = (dir === 'right' || dir === 'down') === hit.inA
      commit(setRatio(current, hit.node.id, hit.node.ratio + (growing ? resizeStep : -resizeStep)))
    },
    [commit, focusedRef, treeRef],
  )

  useWorkspaceKeys({
    onSplitRight: () => splitFocused('row'),
    onSplitDown: () => splitFocused('column'),
    onFocusDirection: moveFocus,
    onResize: resizeFocused,
    onDigit: (position) => {
      const target = paneIds(treeRef.current)[position - 1]
      if (target) focusPane(target)
    },
    onShortcuts: () => setShowShortcuts(true),
  })

  const resizeSplit = useCallback(
    (splitId: string, ratio: number) => {
      if (treeRef.current) commit(setRatio(treeRef.current, splitId, ratio))
    },
    [commit, treeRef],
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
      <TileDivider dir={node.dir} splitId={node.id} onResize={props.onResizeSplit} />
      <div className="tile-cell" style={{ flex: 1 }}>
        <NodeView {...props} node={node.b} />
      </div>
    </div>
  )
}

// PaneView is one pane: its tab strip above a hosted SessionView, with drop
// zones for tabs (strip) and edges (split), and a right-click menu over the
// tabs. memo'd: a divider drag re-renders only the two resized cells, the
// panes' props are the stable callbacks and the moved hint.
const PaneView = memo(function PaneView({
  pane,
  focused,
  dragging,
  dropHint,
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

  return (
    <div
      className={`tile-pane ${isFocused ? 'focused' : ''}`}
      data-pane-id={pane.id}
      onPointerDown={() => onFocusPane(pane.id)}
    >
      <TileTabStrip
        pane={pane}
        isFocused={isFocused}
        hint={hint}
        groupHint={groupHint}
        onActivateTab={onActivateTab}
        onCloseTab={onCloseTab}
        onOpenSession={onOpenSession}
        onStartDrag={onStartDrag}
        onAllowDrop={onAllowDrop}
        onDropZone={onDropZone}
        onDragEnd={onDragEnd}
      />

      {dragging &&
        (['top', 'bottom', 'left', 'right'] as const).map((zone) => (
          <div
            key={zone}
            className={`drop-edge ${zone} ${hint === zone ? 'hinted' : ''}`}
            onDragOver={(ev) => onAllowDrop(ev, pane.id, zone)}
            onDrop={(ev) => {
              ev.preventDefault()
              ev.stopPropagation()
              onDropZone(ev, pane.id, zone)
            }}
          />
        ))}

      <div
        className="tile-body"
        role="tabpanel"
        id={`tile-panel-${pane.id}`}
        aria-labelledby={`tile-tab-${pane.id}-${pane.active}`}
      >
        {/* focus follows the focused pane: dialogs take the caret there while
            background sessions surface them through attention
            (dialog-focus-policy.md), and only the focused pane's stream
            answers Escape with an interrupt */}
        <SessionView sessionId={pane.active} focused={isFocused} />
      </div>
    </div>
  )
})
