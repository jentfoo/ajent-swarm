import { Fragment, useEffect, useMemo, useState } from 'react'

import { useLatest } from '../hooks/primitives/useLatest'
import type { ReactElement, ReactNode } from 'react'

import { RenameEditorModal } from '../session/RenameControl'
import { SessionContextMenu, useSessionMenu } from '../session/SessionContextMenu'
import { SessionCheckOff, SessionRowFacts } from '../session/SessionRowFacts'
import { SessionResumeButton } from '../session/SessionResumeButton'
import { SessionStopButton } from '../session/SessionStopButton'
import { MoreHorizontalIcon } from '../ui/icons'
import { sessionDrag, useSessionDrag } from '../ui/dndContext'
import { groupColorStyle, groupMemberCounts } from '../ui/groups'
import { NewerFormatBadge } from '../session/NewerFormatBadge'
import { useSessionNamer } from '../hooks/useSessionLabel'
import { Toasts } from '../ui/Toasts'
import { useGroupWrites } from '../hooks/useGroupWrites'
import { useSwarm } from '../providers/swarm'
import { useAttention, useDrafts } from '../providers/workspace'
import {
  chainNoticeOf,
  groupPositions,
  instanceKey,
  isActionable,
  twinIds,
} from '../state/attention'
import type { GroupStackPos } from '../state/attention'
import { SettingsScreen } from './SettingsScreen'
import { ChainPickerScreen } from './ChainScreens'
import { useLongPress } from '../ui/useLongPress'
import { groupSwitcherRows } from './switcher'
import type { SwitcherRow } from './switcher'

// SwitcherRows renders the launcher's touch rows grouped under the shared rail
// headings plus the Recent tail: the name, status and queued-count badges on
// the first line with the workspace path and reason line beneath, a check-off
// riding the reason line on actionable attention states (never on neutral
// waiting or ended rows), and one ⋯ trigger holding the trailing edge, opening
// the shared session menu at the button (agent settings, chain new session,
// chain after, rename) so none of them depend on a long press. The row
// itself opens on tap; its Open control stays in the tree for keyboard and
// screen reader users and reveals itself on keyboard focus. Stopping is
// common enough to sit on the row: live rows carry an armed inline Stop like
// ended rows keep an inline Resume, the menu has neither and it is the
// primary action there. A held drag lifts its row and groups it with the row
// released under the finger, the same drop the desktop rail takes; rename
// edits the stored swarm title rather than ajent's own session names, and
// platform back peels the editor alone, leaving the rows beneath intact.
export function SwitcherRows({
  rows,
  onOpen,
}: {
  rows: SwitcherRow[]
  onOpen: (row: SwitcherRow) => void
}) {
  // the row itself, not its id, so a listing refresh can never crash the
  // editor with a lookup miss
  const [renaming, setRenaming] = useState<SwitcherRow | null>(null)
  const [settingsId, setSettingsId] = useState<string | null>(null)
  const [chainParent, setChainParent] = useState<SwitcherRow | null>(null)
  // the live held drag across rows: the source row and the row under the
  // finger, lifted state so every row can highlight itself as the target
  const [drag, setDrag] = useState<{ sourceId: string; target: string | null } | null>(null)
  const { setChainDraft, setQueueDraft } = useDrafts()
  const { sessionsLoaded } = useSwarm()
  // grouping writes report through their own stack like the desktop rail's drops
  const { group: groupWrite, toasts } = useGroupWrites()
  // the rows feed the member counts unnamed dots report
  const groupCounts = useMemo(() => groupMemberCounts(rows.map((r) => r.listing)), [rows])
  // sessions listed twice carry a pid badge so the rows stay tellable apart
  const twins = useMemo(() => twinIds(rows), [rows])

  // the shared drop rule every surface reads: an alive row takes a group drop
  // unless the drag lifts from it; the row under the finger resolves here
  const canDropOn = useMemo(() => {
    const alive = new Set(rows.filter((r) => r.status !== 'ended').map((r) => r.sessionId))
    return (sessionId: string) => alive.has(sessionId)
  }, [rows])

  // the roster has not committed yet: loading reads truthfully instead of
  // claiming an empty fleet
  if (!sessionsLoaded) {
    return (
      <p className="muted rows-empty" role="status" aria-busy="true">
        Loading sessions…
      </p>
    )
  }
  if (rows.length === 0) {
    return <p className="muted rows-empty">No sessions yet. Launch one above.</p>
  }
  const sections = groupSwitcherRows(rows)
  return (
    <>
      <div className="switcher-rows" role="list">
        {sections.map((group) => {
          // stack positions ride adjacency within the rendered section, so a
          // pinned or capped section still reads its own ends; the listing
          // carries the group fact, the projection feeds the shared adjacency
          // rule so the stacks match the rows that render grouped
          const positions = groupPositions(
            group.rows.map((row) => ({
              sessionId: row.sessionId,
              pid: row.pid,
              groupId: row.listing.groupId,
            })),
          )
          return (
            <Fragment key={group.section}>
              <div className="rail-section-title">
                {group.title} <span className="muted">({group.rows.length})</span>
              </div>
              {group.rows.map((row) => (
                <SwitchRow
                  key={instanceKey(row.sessionId, row.pid)}
                  row={row}
                  twin={twins.has(row.sessionId)}
                  pos={positions.get(instanceKey(row.sessionId, row.pid))}
                  groupCounts={groupCounts}
                  drag={drag}
                  canDropOn={canDropOn}
                  onOpen={onOpen}
                  onRename={() => setRenaming(row)}
                  onSettings={() => setSettingsId(row.sessionId)}
                  onChain={() => setChainParent(row)}
                  onDragStart={() => setDrag({ sourceId: row.sessionId, target: null })}
                  onDragTarget={(target) =>
                    setDrag((cur) => (cur === null ? cur : { ...cur, target }))
                  }
                  onDragEnd={() => {
                    setDrag(null)
                    // the shared store clears whatever finger released it, so
                    // the composer's file-drop gate never reads a stale drag
                    sessionDrag.end()
                  }}
                  onDrop={(anchorId) => {
                    setDrag(null)
                    sessionDrag.end()
                    // the dropped-on row anchors, the dragged session joins it
                    groupWrite(anchorId, [row.sessionId])
                  }}
                />
              ))}
            </Fragment>
          )
        })}
      </div>
      {/* the shared rename editor (session/RenameControl) rides above the
          rows as a modal, like every other surface, and as its own history
          layer on phones */}
      {renaming !== null && (
        <RenameEditorModal
          sessionId={renaming.sessionId}
          initial={renaming.label}
          historyLayer
          onDone={() => setRenaming(null)}
        />
      )}
      {/* one pushed settings screen, rebound to whichever row was tapped */}
      {settingsId !== null && (
        <SettingsScreen sessionId={settingsId} open onClose={() => setSettingsId(null)} />
      )}
      {/* the chain target picker rides above the rows as its own pushed
          screen, picking one lands the shared draft and the editor screen
          takes over */}
      {chainParent !== null && (
        <ChainPickerScreen
          parentId={chainParent.sessionId}
          onClose={() => setChainParent(null)}
          onPick={(childId) => {
            setChainParent(null)
            setChainDraft({ parentId: chainParent.sessionId, childId })
          }}
          onQueueNew={() => {
            setChainParent(null)
            setQueueDraft({ parentId: chainParent.sessionId })
          }}
        />
      )}
      {/* the stack sits outside the list role, its rows are no list items */}
      <Toasts {...toasts} />
    </>
  )
}

// SwitchRow renders one launcher row: a shrinking text column (name, badges,
// path, reason with its check-off) beside the trailing action edge, the row
// content the shared SessionRowFacts carries. The group dot leads the name
// line and the row washes in its group's hue. Twins badge their pid, a
// state's age rides beside the status, and held seats and swarm-spawned runs
// badge the reason line like the desktop cards. The row itself opens on tap
// while the Open control inside gives keyboard users the same activation, and
// the ⋯ trigger opens the shared session menu at the button, carrying the
// row's agent settings, rename and chain entries.
function SwitchRow({
  row,
  twin,
  pos,
  groupCounts,
  drag,
  canDropOn,
  onOpen,
  onRename,
  onSettings,
  onChain,
  onDragStart,
  onDragTarget,
  onDragEnd,
  onDrop,
}: {
  row: SwitcherRow
  twin: boolean // another live row serves the same session id
  pos: GroupStackPos | undefined
  groupCounts: ReadonlyMap<string, number> // unnamed dots' member counts
  drag: { sourceId: string; target: string | null } | null
  canDropOn: (sessionId: string) => boolean
  onOpen: (row: SwitcherRow) => void
  onRename: () => void
  onSettings: () => void
  onChain: () => void
  onDragStart: () => void
  onDragTarget: (sessionId: string | null) => void
  onDragEnd: () => void
  onDrop: (anchorId: string) => void
}) {
  const { itemFor } = useAttention()
  const nameFor = useSessionNamer()
  const { menu, openSessionMenuAt, closeSessionMenu } = useSessionMenu()
  // the shared drag store drives every surface's droppable rule: an alive row
  // takes a drop unless the drag lifts from it
  const { dragging } = useSessionDrag()
  const ended = row.status === 'ended'
  const droppable = !ended && dragging !== null && dragging.lead !== row.sessionId
  // pressed styles the row, the handlers spread without it; the hold opens
  // the shared session menu at the press point, and on live rows the same
  // held press converts into a group drag once it moves
  const {
    pressed,
    dragging: lifted,
    ...pressProps
  } = useLongPress(
    (x, y) => openSessionMenuAt(x, y, row.sessionId),
    ended
      ? undefined
      : {
          canDrop: (id) => id !== row.sessionId && canDropOn(id),
          // the drag takes over the held press, its menu closes and the
          // launcher learns the live drag it highlights targets under
          onDragStart: () => {
            closeSessionMenu()
            // the shared store drives every surface's droppable rule, the
            // pressed and target visuals stay local
            sessionDrag.begin(row.sessionId)
            onDragStart()
          },
          onDragTarget,
          onDrop,
          onDragEnd,
        },
  )
  // the check-off resolves live from the row's own digest instance: a settled
  // row never offers one and a twin never borrows its sibling's item
  const item = itemFor(row.sessionId, row.pid)
  const canCheckOff = row.checkOff && item !== undefined && isActionable(item.kind)
  // a row the listing drops mid-drag still ends it, no row keeps a stale
  // target highlight; the ref keeps the once-registered cleanup current
  const endDragRef = useLatest(onDragEnd)
  useEffect(() => () => endDragRef.current(), [endDragRef])
  // the chain role leads the reason line: a chained follow-up names its parent,
  // the shared derivation the desktop rail reads too
  const chain = item !== undefined ? chainNoticeOf(item, nameFor) : undefined

  const badges: ReactNode = (
    <>
      {/* twins badge their pid so the rows stay tellable apart */}
      {twin && <span className="badge">pid {row.pid ?? 0}</span>}
      {/* a blocked recording explains the resume the row refuses */}
      {row.blocked === true && <NewerFormatBadge />}
      {row.queued > 0 && <span className="badge">{row.queued} queued</span>}
    </>
  )

  return (
    <div
      role="listitem"
      className={`switch-row ${pressed ? 'pressed' : ''} status-${row.status} ${
        lifted ? 'drag-source' : ''
      } ${drag?.target === row.sessionId && droppable ? 'group-target' : ''} ${
        row.listing.groupId !== undefined ? 'grouped' : ''
      }`}
      style={groupColorStyle(row.listing.groupId, row.listing.groupColor)}
      data-group-pos={pos}
      data-session-id={row.sessionId}
      onClick={() => onOpen(row)}
      {...pressProps}
    >
      <span className="switch-main">
        <SessionRowFacts
          variant="switcher"
          sessionId={row.sessionId}
          label={row.label}
          status={row.status}
          oneshot={row.listing.oneshot === true}
          reason={row.reason}
          chain={chain}
          since={row.since}
          workspace={row.listing.workspace}
          group={
            row.listing.groupId !== undefined
              ? {
                  name: row.listing.groupName,
                  members: groupCounts.get(row.listing.groupId) ?? 1,
                }
              : undefined
          }
          badges={badges}
          trailing={
            <>
              {/* a held seat means a takeover is needed; the free default stays quiet */}
              {row.listing.seatHeld && (
                <span className={row.listing.seatOurs ? 'badge accent' : 'badge warn'}>
                  seat: {row.listing.seatHolder || 'held'}
                </span>
              )}
              {row.listing.spawnedBy === 'swarm' && <span className="badge accent">swarm</span>}
            </>
          }
          checkOff={
            canCheckOff && item !== undefined ? (
              <SessionCheckOff item={item} label={row.label} />
            ) : undefined
          }
        />
      </span>
      <RowActions
        row={row}
        onOpen={() => onOpen(row)}
        onMenuAt={(x, y) => openSessionMenuAt(x, y, row.sessionId)}
      />
      <SessionContextMenu
        menu={menu}
        onClose={closeSessionMenu}
        onRename={onRename}
        onChain={onChain}
        onSettings={row.listing.oneshot === true ? undefined : onSettings}
        stop={false} // the row carries its own armed stop
      />
    </div>
  )
}

// RowActions is the row's trailing edge: the keyboard entry's Open control in
// its focus-reveal slot, the state's own verb (armed Stop on live rows,
// one-shots included, a one-shot's stop ends the run; Resume on ended ones
// with a recorded workspace the running ajent can resume), and the ⋯ trigger
// opening the shared session menu at the button, so agent settings, rename
// and the chain entries never depend on a held gesture. It swallows clicks
// and pointer-downs so tapping or holding an action never reads as the row's
// own open or long-press gestures. A refusal reports on its own line under
// the row (the wrapper lays nothing out, see .switch-trailing).
function RowActions({
  row,
  onOpen,
  onMenuAt,
}: {
  row: SwitcherRow
  onOpen: () => void
  onMenuAt: (x: number, y: number) => void
}): ReactElement {
  return (
    <div
      className="switch-actions switch-trailing"
      onClick={(ev) => ev.stopPropagation()}
      onPointerDown={(ev) => ev.stopPropagation()}
    >
      {/* the slot reserves the pill's place, so its focus reveal never reflows
          the row */}
      <span className="switch-open-slot">
        <button type="button" className="switch-open" onClick={onOpen}>
          Open
        </button>
      </span>
      {row.status === 'ended' ? (
        row.listing.workspace &&
        !row.blocked && (
          <SessionResumeButton
            sessionId={row.sessionId}
            workspace={row.listing.workspace}
            model={row.listing.model}
            commandPrefix={row.listing.commandPrefix}
            busyLabel="Resuming…"
          />
        )
      ) : (
        <SessionStopButton sessionId={row.sessionId} pid={row.pid} busyLabel="Stopping…" />
      )}
      <button
        type="button"
        className="icon-btn"
        aria-label={`More actions for ${row.label}`}
        aria-haspopup="menu"
        onClick={(ev) => {
          // the menu anchors at the button's foot like a long press does at
          // the finger, placeMenu adding its own gap and viewport flips
          const box = ev.currentTarget.getBoundingClientRect()
          onMenuAt(box.left, box.bottom)
        }}
      >
        <MoreHorizontalIcon />
      </button>
    </div>
  )
}
