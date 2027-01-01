import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'

import { useSwarm } from '../providers/swarm'
import { useAttention } from '../providers/workspace'
import { useLayoutProfile } from '../state/layoutProfile'
import { useListSelection } from '../hooks/useListSelection'
import { useRovingCursor } from '../hooks/useRovingCursor'
import SessionView from '../session/SessionView'
import { useSessionNamer } from '../hooks/useSessionLabel'
import { useGroupDropTarget, useSessionDrag } from '../ui/dndContext'
import { groupMemberCounts, inGroup } from '../ui/groups'
import type { GroupFilter } from '../ui/groups'
import { Toasts } from '../ui/Toasts'
import { useGroupWrites } from '../hooks/useGroupWrites'
import { SessionContextMenu, useSessionMenu } from '../session/SessionContextMenu'
import { AutoGroupToggle } from '../ui/AutoGroupToggle'
import { useWorkspaceKeys } from './keys'
import { ShortcutOverlay } from './ShortcutOverlay'
import { GroupFilterBar } from './GroupFilterBar'
import { RailRow } from './RailRow'
import {
  attentionSectionTitles,
  instanceKey,
  keysToSessionIds,
  liveGroupFilter,
  groupPositions,
  splitPinned,
} from '../state/attention'
import type { AttentionItem } from '../state/attention'

// FocusedWorkspace answers "what needs me right now": a ranked rail split
// in three queues (states wanting a human answer above, idle agents
// waiting below them, busy sessions last) beside exactly one SessionView.
// Pinned sessions top the rail under their own Pinned section, in pin order
// whatever their live state. Rows are tabbable buttons with an inline
// check-off on actionable ones, matching the j/k shortcuts and mobile's
// switcher rows. Dragging one row onto another groups them: the dropped-on
// row anchors the join or merge, a drag lifted from a picked row carries the
// whole selection, and the rail never reorders beyond the shared clustering.
// A strip of group dots caps the rail and narrows it to one group, or to the
// ungrouped rows, without touching the open view. The selected session
// persists in the layout profile, recently viewed sessions stay warm in the
// store, so swapping rows is instant.
export default function FocusedWorkspace() {
  const { sessions, sessionsLoaded } = useSwarm()
  const { needs, waiting, working, acknowledgeItem } = useAttention()
  const { profile, selectFocusedSession } = useLayoutProfile()
  const pinnedSessionIds = profile.focused.pinnedSessionIds
  const { dragging } = useSessionDrag()

  const [searchParams, setSearchParams] = useSearchParams()
  const selected = profile.focused.selectedSessionId
  // the strip's group filter is view state, never persisted, so a reload never
  // opens onto a narrowed rail
  const [groupFilter, setGroupFilter] = useState<GroupFilter | null>(null)

  // Deep links select their session once, then leave the URL clean.
  useEffect(() => {
    const linked = searchParams.get('session')
    if (linked === null) return
    selectFocusedSession(linked)
    setSearchParams({}, { replace: true })
  }, [searchParams, selectFocusedSession, setSearchParams])

  // the live roster in queue order: the rows the strip lists its groups over
  // and the selection keeps through a filter
  const roster = useMemo(() => [...needs, ...waiting, ...working], [needs, waiting, working])
  // a filter whose last row left reads as no filter, so the rail never holds
  // an empty view over nothing. It narrows every queue alike before the pinned
  // split, so a filtered rail keeps its sections and pin order
  const filter = useMemo(() => liveGroupFilter(roster, groupFilter), [roster, groupFilter])
  const queues = useMemo(() => {
    if (filter === null) return { needs, waiting, working }
    const keep = (list: AttentionItem[]) => list.filter((item) => inGroup(item, filter))
    return { needs: keep(needs), waiting: keep(waiting), working: keep(working) }
  }, [needs, waiting, working, filter])

  // Pinned sessions lead the rail in pin order whatever their live state;
  // the queues below keep only the unpinned rest. Twin rows follow their
  // session id, so both leave their queue and both come back in pin order.
  const { pinnedRows, unpinned } = useMemo(() => {
    const splits = [
      splitPinned(queues.needs, pinnedSessionIds),
      splitPinned(queues.waiting, pinnedSessionIds),
      splitPinned(queues.working, pinnedSessionIds),
    ]
    const pinned = splits
      .flatMap((s) => s.pinned)
      .sort((a, b) => pinnedSessionIds.indexOf(a.sessionId) - pinnedSessionIds.indexOf(b.sessionId))
    return {
      pinnedRows: pinned,
      unpinned: {
        needs: splits[0]!.rest,
        waiting: splits[1]!.rest,
        working: splits[2]!.rest,
      },
    }
  }, [queues, pinnedSessionIds])
  const nameFor = useSessionNamer()

  // the unnamed groups' dots report member counts over the listing, the
  // roster every group write refreshes first
  const groupCounts = useMemo(() => groupMemberCounts(sessions), [sessions])

  // rows is the flat list the keyboard machine reads: cursor
  // fallback, j/k movement, digits and check-off all bind to what renders.
  const rows = useMemo(
    () => [...pinnedRows, ...unpinned.needs, ...unpinned.waiting, ...unpinned.working],
    [pinnedRows, unpinned],
  )
  // the rail is a linear list, so ranges follow row order; the whole roster
  // stays selected through queue moves and a group filter, only a row that
  // leaves prunes
  const rowKeys = useMemo(() => rows.map((item) => instanceKey(item.sessionId, item.pid)), [rows])
  const rosterKeys = useMemo(
    () => roster.map((item) => instanceKey(item.sessionId, item.pid)),
    [roster],
  )
  const selection = useListSelection(rowKeys, rosterKeys, { dismissSelector: '[data-session-id]' })
  // the selection's session ids, twins collapsed: a context menu opened over
  // a picked row acts on every picked session, filtered-out rows included
  const selectedSessionIds = useMemo(
    () => keysToSessionIds(selection.selectedKeys, roster),
    [roster, selection.selectedKeys],
  )
  // the keyboard cursor names one exact instance: twin rows share a session
  // id, so the pid keeps j/k advancing through them one row at a time. While
  // it has not moved it rests on the selected session's row, so a reload
  // re-lands it on the viewed session once the roster commits.
  const selectedKey = rowKeys[rows.findIndex((item) => item.sessionId === selected)] ?? null
  const cursorState = useRovingCursor(rowKeys, selectedKey)
  const { cursorIndex, cursor, byKeyboard: cursorByKeyboard, aim, move, markKeyboard } = cursorState

  const railRef = useRef<HTMLDivElement>(null)
  const mainRef = useRef<HTMLDivElement>(null)
  const [showShortcuts, setShowShortcuts] = useState(false)
  // the open view takes a foreign drop like a rail row: the viewed session is
  // the anchor, so grouping never needs a second stop in the rail
  const mainDroppable = dragging !== null && selected !== undefined && dragging.lead !== selected
  const {
    over: mainOver,
    dragOverProps: mainDragOverProps,
    dragLeaveProps: mainDragLeaveProps,
    dropProps: mainDropProps,
    reset: resetMainOver,
  } = useGroupDropTarget(selected, {
    enabled: mainDroppable,
    // the viewed session anchors; a carried selection moves whole into its
    // group, every named session leaving its former group behind
    onDropped: (anchor, ids) => groupWrite(anchor, [...ids]),
  })
  const { menu, openSessionMenu, closeSessionMenu } = useSessionMenu()
  // grouping writes report through their own stack
  const { group: groupWrite, toasts } = useGroupWrites()

  // focusOpenSession hands the caret to the viewed session: its docked
  // dialog's first answer control when one is up, else the prompt textarea.
  // The selectors stay owned by DialogDock and Composer, and the card scope
  // keeps transient resolved chips from taking the caret. Reports whether
  // the move landed -- a composer disabled while its stream connects takes
  // none.
  const focusOpenSession = useCallback((): boolean => {
    const main = mainRef.current
    if (main === null) return false
    const dialog = main
      .querySelector<HTMLElement>('[aria-label="Open dialogs"] .dialog-card')
      ?.querySelector<HTMLElement>('button:not([disabled]), input:not([disabled])')
    const target = dialog ?? main.querySelector<HTMLElement>('.composer textarea')
    if (target === null) return false
    target.focus()
    return document.activeElement === target
  }, [])

  // the keyboard-open handoff: Enter or Space on a row arms this one-shot and
  // every attempt runs through the effect below. The selected view commits
  // while its stream still connects, so nothing can take focus yet -- the
  // effect then watches for the first target appearing or enabling in the DOM
  // and lands the caret exactly then. Deterministic triggers throughout,
  // never a timeout; pointer selections clear any pending handoff.
  const pendingFocusRef = useRef<string | null>(null)
  const [handoffTick, setHandoffTick] = useState(0)
  useEffect(() => {
    const wanted = pendingFocusRef.current
    if (wanted === null || selected !== wanted) return
    if (focusOpenSession()) {
      pendingFocusRef.current = null
      return
    }
    const main = mainRef.current
    if (main === null) return
    const observer = new MutationObserver(() => {
      if (pendingFocusRef.current !== wanted || !focusOpenSession()) return
      pendingFocusRef.current = null
      observer.disconnect()
    })
    observer.observe(main, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['disabled'],
    })
    return () => observer.disconnect()
  }, [handoffTick, selected, focusOpenSession])

  const open = useCallback(
    (item: AttentionItem, keyboard = false) => {
      selectFocusedSession(item.sessionId)
      aim(instanceKey(item.sessionId, item.pid), keyboard)
      if (!keyboard) {
        pendingFocusRef.current = null // pointer selection never moves focus
        return
      }
      pendingFocusRef.current = item.sessionId
      // re-arming on every keyboard open, same row included, so the effect
      // above owns each attempt
      setHandoffTick((t) => t + 1)
    },
    [selectFocusedSession, aim],
  )

  useWorkspaceKeys({
    onNext: () => move(Math.min(cursorIndex + 1, rows.length - 1)),
    onPrevious: () => move(Math.max(cursorIndex - 1, 0)),
    // the workspace Enter is keyboard activation: it hands focus over too
    onOpen: () => {
      const item = rows[cursorIndex]
      if (!item) return
      selection.pick(instanceKey(item.sessionId, item.pid))
      open(item, true)
    },
    onReview: () => {
      markKeyboard()
      const item = rows[cursorIndex]
      if (item) acknowledgeItem(item)
    },
    onDigit: (position) => {
      cursorState.aim(rowKeys[position - 1] ?? cursor, true)
    },
    // Escape reaches here only when the viewed session claimed nothing: an
    // interrupt wins first, otherwise the rail row takes the caret
    onEscape: () => {
      // a selection clears first; only an empty one hands the caret back to the
      // cursor row
      if (selection.selectedKeys.length > 0) {
        selection.clear()
        return
      }
      railRef.current?.querySelector<HTMLElement>('[data-cursor="true"]')?.focus()
    },
    onShortcuts: () => setShowShortcuts(true),
  })

  // Keep the keyboard cursor visible while it moves.
  useEffect(() => {
    railRef.current
      ?.querySelector<HTMLElement>('[data-cursor="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  // The rail's sections in display order, the three queues titled from the
  // shared model. Rows badge their own kind, so a queue never encodes state,
  // empty sections render no title at all.
  const railSections = (
    [
      { id: 'pinned', title: 'Pinned', rows: pinnedRows },
      { id: 'needs', title: attentionSectionTitles.needs, rows: unpinned.needs },
      { id: 'waiting', title: attentionSectionTitles.waiting, rows: unpinned.waiting },
      { id: 'working', title: attentionSectionTitles.working, rows: unpinned.working },
    ] as const
  ).filter((section) => section.rows.length > 0)

  return (
    <div className="workspace focused-workspace">
      <div className="focus-rail">
        <GroupFilterBar rows={roster} filter={filter} onChange={setGroupFilter} />
        <div
          className="rail-scroll"
          ref={railRef}
          aria-label="Focus queue"
          onContextMenu={(ev) => {
            // blank rail space owns no session menu: clear the selection and
            // keep the browser's menu out of the surface; a portal's event is
            // not the rail's
            if (!ev.currentTarget.contains(ev.target as Node)) return
            if ((ev.target as Element).closest('[data-session-id]') !== null) return
            ev.preventDefault()
            selection.clear()
          }}
        >
          {railSections.length === 0 ? (
            !sessionsLoaded ? (
              // an empty rail claims nothing before the first roster commits
              <p className="muted" role="status" aria-busy="true">
                Loading sessions…
              </p>
            ) : (
              <p className="muted">No sessions running</p>
            )
          ) : (
            railSections.map((section) => {
              // stack positions are a function of adjacency within the rendered
              // section, computed after the pinned split so pulling a member out
              // re-reads who is first and last for the rows that remain
              const positions = groupPositions(section.rows)
              return (
                <div className="rail-section" key={section.id}>
                  <div className="rail-section-title">
                    {section.title} <span className="muted">({section.rows.length})</span>
                  </div>
                  {section.rows.map((item) => {
                    const key = instanceKey(item.sessionId, item.pid)
                    const picked = selection.isSelected(key)
                    return (
                      <RailRow
                        key={key}
                        item={item}
                        row={sessions.find((s) => s.sessionId === item.sessionId)}
                        label={nameFor(item.sessionId)}
                        isCursor={key === cursor}
                        cursorByKeyboard={cursorByKeyboard}
                        isSelected={item.sessionId === selected}
                        picked={picked}
                        pos={positions.get(key)}
                        groupCounts={groupCounts}
                        droppable={dragging !== null && dragging.lead !== item.sessionId}
                        bulkIds={picked ? selectedSessionIds : undefined}
                        onOpen={open}
                        onPick={selection.pick}
                        onModifierClick={selection.modifierClick}
                        onOpenMenu={openSessionMenu}
                        onGroup={groupWrite}
                        onDragEnd={resetMainOver}
                      />
                    )
                  })}
                </div>
              )
            })
          )}
        </div>
        {/* the launch grouping switch lives at the rail's foot, outside the
            scroll port, exactly where its effects show up as colored rows */}
        <div className="rail-footer">
          {selection.selectedKeys.length > 1 && (
            <div className="rail-selection">
              <span className="muted">{selection.selectedKeys.length} selected</span>
              <button type="button" onClick={selection.clear}>
                Clear selection
              </button>
            </div>
          )}
          <AutoGroupToggle />
        </div>
      </div>

      <div
        className={`workspace-main ${mainOver ? 'group-target' : ''}`}
        ref={mainRef}
        {...mainDragOverProps}
        {...mainDragLeaveProps}
        {...mainDropProps}
      >
        {selected ? (
          <SessionView sessionId={selected} />
        ) : (
          <div className="workspace-placeholder muted">
            <p>Select a session from the rail.</p>
            <p className="rail-hint">j/k to move · Enter to open · ? for shortcuts</p>
          </div>
        )}
      </div>

      {showShortcuts && <ShortcutOverlay mode="focused" onClose={() => setShowShortcuts(false)} />}
      <SessionContextMenu menu={menu} onClose={closeSessionMenu} />
      <Toasts {...toasts} />
    </div>
  )
}
