import { memo } from 'react'
import type { MouseEvent } from 'react'

import type { SessionStatus } from '../api/types'
import { useSessionNamer } from '../hooks/useSessionLabel'
import { chainNoticeOf, instanceKey, isActionable, sessionBadgeOf } from '../state/attention'
import type { AttentionItem, GroupStackPos } from '../state/attention'
import { innerControl, sessionDrag, startSessionDrag, useGroupDropTarget } from '../ui/dndContext'
import { overlayOpen } from '../ui/overlayStack'
import { groupColorStyle } from '../ui/groups'
import { RenameControl } from '../session/RenameControl'
import { SessionCheckOff, SessionRowFacts } from '../session/SessionRowFacts'

interface RailRowProps {
  item: AttentionItem
  // the listing row, the workspace path reads from it
  row: SessionStatus | undefined
  label: string
  isCursor: boolean
  cursorByKeyboard: boolean
  isSelected: boolean
  picked: boolean
  pos: GroupStackPos | undefined
  groupCounts: ReadonlyMap<string, number>
  // a drag never marks its own row as the target: self-drops cannot happen
  droppable: boolean
  // the whole selection when this row is in it, a lift carries it
  bulkIds?: readonly string[]
  onOpen: (item: AttentionItem, keyboard: boolean) => void
  onPick: (key: string) => void
  onModifierClick: (key: string, ev: MouseEvent) => boolean
  onOpenMenu: (ev: MouseEvent, sessionId: string, ids: readonly string[]) => void
  onGroup: (anchorId: string, ids: readonly string[]) => void
  // the parent's own drop target releases its highlight with the drag
  onDragEnd: () => void
}

// RailRow is one ranked row of the focus rail: a memo'd draggable button over
// the shared SessionRowFacts, owning its group-drop glue and its drag lift.
// The per-row context menu stays in the parent.
export const RailRow = memo(function RailRow({
  item,
  row,
  label,
  isCursor,
  cursorByKeyboard,
  isSelected,
  picked,
  pos,
  groupCounts,
  droppable,
  bulkIds,
  onOpen,
  onPick,
  onModifierClick,
  onOpenMenu,
  onGroup,
  onDragEnd,
}: RailRowProps) {
  const nameFor = useSessionNamer()
  const key = instanceKey(item.sessionId, item.pid)
  const chain = chainNoticeOf(item, nameFor)
  const {
    over: groupOver,
    dragOverProps,
    dragLeaveProps,
    dropProps,
  } = useGroupDropTarget(item.sessionId, {
    enabled: droppable,
    // the dropped-on row anchors; a carried selection moves whole into its
    // group, every named session leaving its former group behind
    onDropped: onGroup,
  })

  return (
    <div
      role="button"
      tabIndex={0}
      className={`rail-row kind-${item.kind} ${isSelected ? 'selected' : ''} ${
        picked ? 'picked' : ''
      } ${item.groupId !== undefined ? 'grouped' : ''} ${groupOver ? 'group-target' : ''}`}
      aria-pressed={picked}
      style={groupColorStyle(item.groupId, item.groupColor)}
      data-group-pos={pos}
      data-cursor={isCursor || undefined}
      data-cursor-keyboard={isCursor && cursorByKeyboard ? true : undefined}
      data-session-id={item.sessionId}
      draggable
      onDragStart={(ev) => {
        // inner controls own their gestures: a rename or check-off press
        // never starts a row drag. A grab on a picked row carries the whole
        // selection with it
        if (ev.target !== ev.currentTarget) return
        startSessionDrag(ev, item.sessionId, picked ? bulkIds : undefined)
      }}
      onDragEnd={() => {
        onDragEnd()
        sessionDrag.end()
      }}
      {...dragOverProps}
      {...dragLeaveProps}
      {...dropProps}
      onMouseDown={(ev) => {
        // a modifier press never text-selects the row; inner controls keep
        // their own gesture
        if ((ev.shiftKey || ev.ctrlKey || ev.metaKey) && !innerControl(ev, { includeLinks: true }))
          ev.preventDefault()
      }}
      onClick={(ev) => {
        if (!ev.currentTarget.contains(ev.target as Node)) return
        // shift ranges from the anchor, ctrl/cmd toggles the row alone; a
        // plain click picks the row alone and opens the session, so the
        // next shift or ctrl gesture starts from it
        if (onModifierClick(key, ev)) {
          ev.preventDefault()
          return
        }
        onPick(key)
        onOpen(item, false)
      }}
      onContextMenu={(ev) => {
        if (!ev.currentTarget.contains(ev.target as Node)) return
        // a press on an unpicked row makes it the whole selection, so the
        // menu speaks for that row alone; a picked row keeps every pick
        if (!picked) onPick(key)
        onOpenMenu(ev, item.sessionId, picked ? (bulkIds ?? [item.sessionId]) : [item.sessionId])
      }}
      onKeyDown={(ev) => {
        // a tabbable row activates itself like the native button it imitates
        // preventDefault stands the global Enter binding down, inner controls
        // keep their own activation; keyboard activation hands focus over.
        // Rows are page content: an open overlay layer owns the keys, the
        // same stand-down the global bindings take
        if (overlayOpen()) return
        if (ev.target !== ev.currentTarget) return
        if (ev.key !== 'Enter' && ev.key !== ' ') return
        ev.preventDefault()
        onPick(key)
        onOpen(item, true)
      }}
    >
      <SessionRowFacts
        variant="rail"
        sessionId={item.sessionId}
        label={label}
        status={sessionBadgeOf(item.running, item)}
        oneshot={item.oneshot === true}
        reason={item.reason}
        chain={chain}
        since={item.since}
        workspace={row?.workspace}
        group={
          item.groupId !== undefined
            ? {
                name: item.groupName,
                members: groupCounts.get(item.groupId) ?? 1,
              }
            : undefined
        }
        nameTrailing={<RenameControl sessionId={item.sessionId} label={label} />}
        working={item.kind === 'working'}
        checkOff={
          isActionable(item.kind) ? <SessionCheckOff item={item} label={label} /> : undefined
        }
      />
    </div>
  )
})
