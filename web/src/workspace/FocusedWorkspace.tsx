import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'

import { useSwarm } from '../providers/swarm'
import { useAuth } from '../providers/auth'
import { useWorkspace } from '../providers/workspace'
import { useNow } from '../hooks/useNow'
import SessionView from '../screens/SessionView'
import { RenameControl } from '../session/RenameControl'
import { tildePath } from '../session/names'
import { relativeTime } from '../session/rewind'
import { useSessionNamer } from '../session/useSessionLabel'
import { sessionDrag, useSessionDrag } from '../ui/dndContext'
import { CheckIcon } from '../ui/icons'
import { GroupDot } from '../ui/GroupDot'
import { groupColorStyle, groupMemberCounts } from '../ui/groups'
import { Toasts } from '../hooks/Toasts'
import { useGroupWrites } from '../hooks/useGroupWrites'
import { SessionContextMenu, useSessionMenu } from '../session/SessionContextMenu'
import { AutoGroupToggle } from '../ui/AutoGroupToggle'
import { useWorkspaceKeys } from './keys'
import { ShortcutOverlay } from './ShortcutOverlay'
import { StatusBadge } from '../session/StatusBadge'
import { OneshotBadge } from '../session/OneshotBadge'
import {
  attentionSectionTitles,
  chainNoticeOf,
  instanceKey,
  isActionable,
  groupPositions,
  sessionBadgeOf,
} from './attention'
import type { AttentionItem, GroupStackPos } from './attention'

// FocusedWorkspace answers "what needs me right now": a ranked rail split
// in three queues (states wanting a human answer above, idle agents
// waiting below them, busy sessions last) beside exactly one SessionView.
// Pinned sessions top the rail under their own Pinned section, in pin order
// whatever their live state. Rows are tabbable buttons with an inline
// check-off on actionable ones, matching the j/k shortcuts and mobile's
// switcher rows. Dragging one row onto another groups them: the dropped-on
// row anchors the join or merge, and the rail never reorders beyond the
// shared clustering. The selected session persists in the layout profile,
// recently viewed sessions stay warm in the store, so swapping rows is instant.
export default function FocusedWorkspace() {
  const { sessions, sessionsLoaded } = useSwarm()
  const auth = useAuth()
  const {
    needs,
    waiting,
    working,
    acknowledgeItem,
    profile,
    selectFocusedSession,
    pinnedSessionIds,
    setGroupDraft,
  } = useWorkspace()
  const { dragging } = useSessionDrag()

  const [searchParams, setSearchParams] = useSearchParams()
  const selected = profile.focused.selectedSessionId

  // Deep links select their session once, then leave the URL clean.
  useEffect(() => {
    const linked = searchParams.get('session')
    if (linked === null) return
    selectFocusedSession(linked)
    setSearchParams({}, { replace: true })
  }, [searchParams, selectFocusedSession, setSearchParams])

  // Pinned sessions lead the rail in pin order whatever their live state;
  // the queues below keep only the unpinned rest.
  const pinnedRows = useMemo(() => {
    const live = [...needs, ...waiting, ...working].filter((item) =>
      pinnedSessionIds.includes(item.sessionId),
    )
    return live.sort(
      (a, b) => pinnedSessionIds.indexOf(a.sessionId) - pinnedSessionIds.indexOf(b.sessionId),
    )
  }, [needs, waiting, working, pinnedSessionIds])
  const unpinned = useMemo(() => {
    const keep = (rows: AttentionItem[]) =>
      rows.filter((item) => !pinnedSessionIds.includes(item.sessionId))
    return { needs: keep(needs), waiting: keep(waiting), working: keep(working) }
  }, [needs, waiting, working, pinnedSessionIds])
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
  const [cursorId, setCursorId] = useState<string | null>(selected ?? rows[0]?.sessionId ?? null)

  // The cursor follows reality through the rows: a row no longer listed
  // (acked, exited) snaps the cursor to the first one, and the selected
  // session stays selected -- the open view never navigates or clears.
  const cursorIndex = Math.max(
    0,
    rows.findIndex((r) => r.sessionId === cursorId),
  )
  const cursor = rows[cursorIndex]?.sessionId ?? null

  const railRef = useRef<HTMLDivElement>(null)
  const mainRef = useRef<HTMLDivElement>(null)
  const [showShortcuts, setShowShortcuts] = useState(false)
  const [groupOver, setGroupOver] = useState<string | null>(null)
  // the open view takes a foreign drop like a rail row: the viewed session is
  // the anchor, so grouping never needs a second stop in the rail
  const [mainOver, setMainOver] = useState(false)
  const mainDroppable = dragging !== null && selected !== undefined && dragging !== selected
  const { menu, openSessionMenu, closeSessionMenu } = useSessionMenu()
  const now = useNow(15_000)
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
    (sessionId: string, keyboard = false) => {
      selectFocusedSession(sessionId)
      setCursorId(sessionId)
      if (!keyboard) {
        pendingFocusRef.current = null // pointer selection never moves focus
        return
      }
      pendingFocusRef.current = sessionId
      // re-arming on every keyboard open, same row included, so the effect
      // above owns each attempt
      setHandoffTick((t) => t + 1)
    },
    [selectFocusedSession],
  )

  useWorkspaceKeys({
    onNext: () => setCursorId(rows[Math.min(cursorIndex + 1, rows.length - 1)]?.sessionId ?? null),
    onPrevious: () => setCursorId(rows[Math.max(cursorIndex - 1, 0)]?.sessionId ?? null),
    // the workspace Enter is keyboard activation: it hands focus over too
    onOpen: () => {
      if (cursor) open(cursor, true)
    },
    onReview: () => {
      const item = rows[cursorIndex]
      if (item) acknowledgeItem(item)
    },
    onDigit: (position) => setCursorId(rows[position - 1]?.sessionId ?? cursor),
    // Escape reaches here only when the viewed session claimed nothing: an
    // interrupt wins first, otherwise the rail row takes the caret
    onEscape: () => {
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

  const renderRow = (item: AttentionItem, pos: GroupStackPos | undefined) => {
    const isCursor = item.sessionId === cursor
    const isSelected = item.sessionId === selected
    // the stored swarm title leads, its workspace path sits below in small
    // muted text so long titles keep the whole line
    const row = sessions.find((s) => s.sessionId === item.sessionId)
    const label = nameFor(item.sessionId)
    // a drag never marks its own row as the target: self-drops cannot happen
    const droppable = dragging !== null && dragging !== item.sessionId
    return (
      <div
        key={`${item.sessionId}:${item.pid}`}
        role="button"
        tabIndex={0}
        className={`rail-row kind-${item.kind} ${isSelected ? 'selected' : ''} ${
          item.groupId !== undefined ? 'grouped' : ''
        } ${groupOver === item.sessionId ? 'group-target' : ''}`}
        style={groupColorStyle(item.groupId, item.groupColor)}
        data-group-pos={pos}
        data-cursor={isCursor || undefined}
        data-session-id={item.sessionId}
        draggable
        onDragStart={(ev) => {
          // inner controls own their gestures: a rename or check-off press
          // never starts a row drag
          if (ev.target !== ev.currentTarget) return
          ev.dataTransfer.setData('text/plain', item.sessionId) // Firefox drags need data
          ev.dataTransfer.effectAllowed = 'link'
          sessionDrag.begin(item.sessionId)
        }}
        onDragEnd={() => {
          setGroupOver(null)
          setMainOver(false)
          sessionDrag.end()
        }}
        onDragOver={(ev) => {
          // rail drops only group, they never reorder, so every foreign row
          // highlights as a target while a drag flies
          if (!droppable) return
          ev.preventDefault()
          ev.dataTransfer.dropEffect = 'link'
          setGroupOver(item.sessionId)
        }}
        onDragLeave={(ev) => {
          // leaving for a child control is not leaving the row, the highlight
          // holds while the pointer crosses inner buttons
          if (ev.currentTarget.contains(ev.relatedTarget as Node)) return
          if (groupOver === item.sessionId) setGroupOver(null)
        }}
        onDrop={(ev) => {
          if (!droppable) return
          ev.preventDefault()
          // the dropped-on row anchors, the dragged session joins its group
          groupWrite(item.sessionId, dragging)
          setGroupOver(null)
          sessionDrag.end()
        }}
        onClick={() => open(item.sessionId)}
        onContextMenu={(ev) => openSessionMenu(ev, item.sessionId)}
        onKeyDown={(ev) => {
          // a tabbable row activates itself like the native button it imitates
          // preventDefault stands the global Enter binding down, inner controls
          // keep their own activation; keyboard activation hands focus over
          if (ev.target !== ev.currentTarget) return
          if (ev.key !== 'Enter' && ev.key !== ' ') return
          ev.preventDefault()
          open(item.sessionId, true)
        }}
      >
        <span className="rail-top">
          {item.groupId !== undefined && (
            <GroupDot
              name={item.groupName}
              members={groupCounts.get(item.groupId) ?? 1}
              onOpen={() => setGroupDraft({ sessionId: item.sessionId })}
            />
          )}
          <span className="rail-name">{label}</span>
          <RenameControl sessionId={item.sessionId} label={label} />
          <span className="rail-meta">
            {/* the shared badge derivation: a chained wait outranks plain
                waiting, so queued follow-up sessions never read as idle */}
            <StatusBadge status={sessionBadgeOf(item.running, item)} />
            {/* the glyph alone fits the rail row */}
            {item.oneshot === true && <OneshotBadge compact />}
            {/* since=0 is a row without a wait stamp */}
            {item.since > 0 && (
              <span className="muted rail-wait">
                {relativeTime(item.since, now, { bare: true })}
              </span>
            )}
          </span>
        </span>
        {row?.workspace && (
          <span className="rail-path muted" title={row.workspace}>
            {tildePath(row.workspace, auth.home)}
          </span>
        )}
        {/* the check-off mirrors mobile's switcher: one shared ack path,
            settled on every device */}
        <span className="rail-bottom">
          <span className="rail-reason">
            {(chainNoticeOf(item, nameFor) ?? item.reason) ||
              (item.kind === 'working' ? 'working…' : '')}
          </span>
          {isActionable(item.kind) && (
            <button
              type="button"
              className="rail-check icon-btn"
              aria-label={`Mark ${label} reviewed`}
              onClick={(ev) => {
                ev.stopPropagation()
                acknowledgeItem(item)
              }}
            >
              <CheckIcon />
            </button>
          )}
        </span>
      </div>
    )
  }

  return (
    <div className="workspace focused-workspace">
      <div className="focus-rail">
        <div className="rail-scroll" ref={railRef} aria-label="Focus queue">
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
                  {section.rows.map((item) =>
                    renderRow(item, positions.get(instanceKey(item.sessionId, item.pid))),
                  )}
                </div>
              )
            })
          )}
        </div>
        {/* the launch grouping switch lives at the rail's foot, outside the
            scroll port, exactly where its effects show up as colored rows */}
        <div className="rail-footer">
          <AutoGroupToggle />
        </div>
      </div>

      <div
        className={`workspace-main ${mainOver ? 'group-target' : ''}`}
        ref={mainRef}
        onDragOver={(ev) => {
          if (!mainDroppable) return
          ev.preventDefault()
          ev.dataTransfer.dropEffect = 'link'
          setMainOver(true)
        }}
        onDragLeave={(ev) => {
          if (mainOver && !ev.currentTarget.contains(ev.relatedTarget as Node)) setMainOver(false)
        }}
        onDrop={(ev) => {
          if (!mainDroppable || dragging === null || selected === undefined) return
          ev.preventDefault()
          // the viewed session anchors, the dragged row joins its group
          groupWrite(selected, dragging)
          setMainOver(false)
          sessionDrag.end()
        }}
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
