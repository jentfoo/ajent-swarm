import { useCallback, useRef, useState } from 'react'
import type { MouseEvent, ReactElement } from 'react'

import { childEnded } from '../api/types'
import type { SessionStatus } from '../api/types'
import { useArmedConfirm } from '../hooks/useArmedConfirm'
import { useStop } from '../hooks/useStop'
import { Toasts } from '../ui/Toasts'
import { useGroupWrites } from '../hooks/useGroupWrites'
import { MenuPopover } from '../ui/MenuPopover'
import { PinIcon } from '../ui/icons'
import { useSwarm } from '../providers/swarm'
import { useSessionActions } from './sessionActions'

// SessionMenuPoint is where a context menu opened, the session it acts on,
// the whole selection when it acts on several, and an open counter so the
// inner body remounts per open and armed stop state never survives a close.
interface SessionMenuPoint {
  x: number
  y: number
  sessionId: string
  // the pointer's session leads; a single-session menu still carries it alone
  sessionIds: string[]
  epoch: number
}

// useSessionMenu is the open-state helper every surface shares: one menu at a
// time, opening already prevents the browser's own menu. Pointer-driven
// surfaces open through openSessionMenu, held-touch surfaces through
// openSessionMenuAt with the press point. A surface with a selection passes
// it as sessionIds, so a press on a selected row acts on the whole selection.
export function useSessionMenu(): {
  menu: SessionMenuPoint | null
  openSessionMenu: (ev: MouseEvent, sessionId: string, sessionIds?: readonly string[]) => void
  openSessionMenuAt: (
    x: number,
    y: number,
    sessionId: string,
    sessionIds?: readonly string[],
  ) => void
  closeSessionMenu: () => void
} {
  const [menu, setMenu] = useState<SessionMenuPoint | null>(null)
  const epoch = useRef(0)
  const openAt = useCallback(
    (x: number, y: number, sessionId: string, sessionIds?: readonly string[]) => {
      epoch.current += 1
      // the pointer's session always leads, duplicates (twin rows) name one
      setMenu({
        x,
        y,
        sessionId,
        sessionIds: [...new Set([sessionId, ...(sessionIds ?? [])])],
        epoch: epoch.current,
      })
    },
    [],
  )
  return {
    menu,
    openSessionMenu: (ev, sessionId, sessionIds) => {
      ev.preventDefault()
      openAt(ev.clientX, ev.clientY, sessionId, sessionIds)
    },
    openSessionMenuAt: openAt,
    closeSessionMenu: () => setMenu(null),
  }
}

// SessionContextMenu is the right-click menu over a session surface: the
// pointer lands in an invisible zero-size span the menu anchors beside, so
// MenuPopover keeps its viewport flipping and overlay-stack dismissal. The
// body remounts per open (the epoch key), so the armed stop resets between
// opens. The pin entry leads: it flips the session's focus-rail pin, reading
// Pin or Unpin by the state it is about to leave. One entry chains a fresh
// session behind this one through the workspace provider's queue draft and
// the shared form shells, an optional chain entry (mobile rows) opens the
// pushed target picker; both chain entries show only while the session runs,
// an optional agent settings entry (mobile rows) opens that session's
// settings surface, a Group… entry lands the shared group editor or picker
// through its draft, an optional rename entry covers surfaces without an
// inline pencil (mobile rows), and the armed stop is the same guard the
// cards' stop buttons carry. A one-shot run drops the settings, stop and
// chain entries. Surfaces that keep their own stop button pass
// stop={false} to drop the entry (mobile rows).
//
// A menu opened over a selection acts on every selected session instead: the
// single-session entries stand down and Group moves the selection into one new
// group, Dissolve removes every group the selection touches (armed, since it
// also removes the members left unselected) and Stop stops each live one. A
// selection that is exactly one whole group has nothing to group, so the entry
// stands down; a subset still splits into a new group.
export function SessionContextMenu({
  menu,
  onClose,
  onRename,
  onChain,
  onSettings,
  stop = true,
}: {
  menu: SessionMenuPoint | null
  onClose: () => void
  onRename?: () => void
  onChain?: () => void
  onSettings?: () => void
  stop?: boolean
}): ReactElement | null {
  if (menu === null) return null
  return (
    <MenuBody
      key={menu.epoch}
      menu={menu}
      onClose={onClose}
      onRename={onRename}
      onChain={onChain}
      onSettings={onSettings}
      stop={stop}
    />
  )
}

function MenuBody({
  menu,
  onClose,
  onRename,
  onChain,
  onSettings,
  stop: withStop,
}: {
  menu: SessionMenuPoint
  onClose: () => void
  onRename?: () => void
  onChain?: () => void
  onSettings?: () => void
  stop?: boolean
}): ReactElement {
  const { sessions } = useSwarm()
  // the bulk grouping and dissolution writes report through the shared path,
  // its stack renders under the menu so a refusal names itself while it stays
  // open
  const { groupSessions, dissolveGroups, toasts } = useGroupWrites()
  const anchorRef = useRef<HTMLSpanElement>(null)
  // every stop rides the shared path, one request each and one roster refresh
  // after; its inline error renders under the items
  const { stopMany, stoppingId, error } = useStop()
  const stopping = stoppingId !== null
  // the ended tail keeps resume instead of stop, like the cards and rows do
  const row = sessions.find((s) => s.sessionId === menu.sessionId)
  const ended = childEnded(row?.state ?? '')
  const oneshot = row?.oneshot === true
  const bulk = menu.sessionIds.length > 1

  // rows resolve at render: a session the roster dropped leaves the action set
  // instead of refusing the whole batch
  const rows = menu.sessionIds
    .map((id) => sessions.find((s) => s.sessionId === id))
    .filter((found): found is SessionStatus => found !== undefined)
  const groupIds = [
    ...new Set(rows.map((s) => s.groupId).filter((id): id is string => id !== undefined)),
  ]
  const together =
    groupIds.length === 1 &&
    rows.length === menu.sessionIds.length &&
    rows.every((s) => s.groupId === groupIds[0])
  // a selection that is exactly one group's whole membership has nothing to
  // split out; a subset still groups, leaving the unnamed members behind
  const groupMembers =
    groupIds.length === 1
      ? sessions.filter((s) => s.groupId === groupIds[0]).map((s) => s.sessionId)
      : []
  const wholeGroup = together && groupMembers.every((id) => menu.sessionIds.includes(id))
  const stoppable = rows.filter((s) => !childEnded(s.state))

  // every stop rides its own request, the roster refreshes once they settle;
  // a refusal stays inline while the sessions that did stop re-badge, and the
  // menu closes only when every named session went down
  const stopAll = (ids: string[]) => {
    void stopMany(ids).then(({ failed }) => {
      if (failed.length === 0) onClose()
    })
  }

  const confirm = useArmedConfirm(() => stopAll([menu.sessionId]), { disabled: stopping })
  const confirmAll = useArmedConfirm(() => stopAll(stoppable.map((s) => s.sessionId)), {
    disabled: stopping,
  })
  const confirmDissolve = useArmedConfirm(() => dissolveGroups(groupIds, onClose))

  return (
    <>
      <span
        ref={anchorRef}
        aria-hidden="true"
        style={{ position: 'fixed', left: menu.x, top: menu.y, width: 0, height: 0 }}
      />
      <MenuPopover
        anchorRef={anchorRef}
        className="menu card"
        role="menu"
        aria-label="Session actions"
        onClose={onClose}
      >
        {bulk ? (
          <>
            {/* the portal bubbles clicks through the React tree into the row
                that opened the menu, every item stands that leak down */}
            {!wholeGroup && rows.length > 1 && (
              <button
                type="button"
                role="menuitem"
                onClick={(ev) => {
                  ev.stopPropagation()
                  groupSessions(
                    rows.map((s) => s.sessionId),
                    onClose,
                  )
                }}
              >
                {`Group ${rows.length} sessions`}
              </button>
            )}
            {/* dissolution removes every group the selection touches, the
                members left unselected included, so it arms like stop */}
            {groupIds.length > 0 && (
              <button
                type="button"
                role="menuitem"
                className={`danger${confirmDissolve.armed ? ' armed' : ''}`}
                onClick={(ev) => {
                  ev.stopPropagation()
                  confirmDissolve.onClick(ev)
                }}
                onBlur={confirmDissolve.onBlur}
              >
                {confirmDissolve.armed
                  ? 'Dissolve?'
                  : `Dissolve ${groupIds.length} group${groupIds.length === 1 ? '' : 's'}`}
              </button>
            )}
            {withStop && stoppable.length > 0 && (
              <button
                type="button"
                role="menuitem"
                className={`danger${confirmAll.armed ? ' armed' : ''}`}
                onClick={(ev) => {
                  ev.stopPropagation()
                  confirmAll.onClick(ev)
                }}
                onBlur={confirmAll.onBlur}
                disabled={stopping}
              >
                {stopping
                  ? 'Stopping…'
                  : confirmAll.armed
                    ? 'Stop?'
                    : `Stop ${stoppable.length} session${stoppable.length === 1 ? '' : 's'}`}
              </button>
            )}
            {error !== '' && <p className="error-text">{error}</p>}
          </>
        ) : (
          <>
            <SingleSessionItems
              sessionId={menu.sessionId}
              onClose={onClose}
              onChain={onChain}
              onRename={onRename}
              onSettings={onSettings}
            />
            {!ended && withStop && (
              <button
                type="button"
                role="menuitem"
                className={`danger${confirm.armed ? ' armed' : ''}`}
                onClick={(ev) => {
                  ev.stopPropagation()
                  confirm.onClick(ev)
                }}
                onBlur={confirm.onBlur}
                disabled={stopping}
              >
                {/* a one-shot's stop is its interrupt, the run ends with the
                    aborted turn, so the label names the run */}
                {stopping
                  ? 'Stopping…'
                  : confirm.armed
                    ? oneshot
                      ? 'Stop run?'
                      : 'Stop?'
                    : oneshot
                      ? 'Stop run'
                      : 'Stop session'}
              </button>
            )}
            {error !== '' && <p className="error-text">{error}</p>}
          </>
        )}
      </MenuPopover>
      {/* grouping refusals toast while the menu stays open for another try */}
      {bulk && <Toasts {...toasts} />}
    </>
  )
}

// SingleSessionItems renders the shared action set for one session: pin, the
// chain entries, an optional agent settings extra, group and rename. Every
// item closes the menu after its run.
function SingleSessionItems({
  sessionId,
  onClose,
  onChain,
  onRename,
  onSettings,
}: {
  sessionId: string
  onClose: () => void
  onChain?: () => void
  onRename?: () => void
  onSettings?: () => void
}): ReactElement {
  const actions = useSessionActions(sessionId, { onChainAfter: onChain, onRename })
  const close = onClose
  // the portal bubbles clicks through the React tree into the row that opened
  // the menu, every item stands that leak down
  const item = (action: { id: string; label: string; run: () => void }): ReactElement => (
    <button
      key={action.id}
      type="button"
      role="menuitem"
      onClick={(ev) => {
        ev.stopPropagation()
        action.run()
        close()
      }}
    >
      {action.label}
    </button>
  )
  return (
    <>
      {/* pin leads the menu; the wording reads the state the flip leaves
          behind, and ended sessions keep it for their next live run */}
      <button
        type="button"
        role="menuitem"
        onClick={(ev) => {
          ev.stopPropagation()
          actions.pin.run()
          close()
        }}
      >
        <PinIcon />
        {actions.pin.label}
      </button>
      {/* a stopped session has no next review point to hand off at, and a
          one-shot exits with its turn so the pump would read it as a lost
          parent: both chain entries stand down for either */}
      {actions.chainNew !== undefined && item(actions.chainNew)}
      {actions.chainAfter !== undefined && item(actions.chainAfter)}
      {onSettings !== undefined && !actions.oneshot && (
        <button
          type="button"
          role="menuitem"
          onClick={(ev) => {
            ev.stopPropagation()
            onSettings()
            close()
          }}
        >
          Agent settings…
        </button>
      )}
      {item(actions.group)}
      {actions.rename !== undefined && item(actions.rename)}
    </>
  )
}
