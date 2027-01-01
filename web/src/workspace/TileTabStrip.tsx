import { useMemo } from 'react'
import type { DragEvent as ReactDragEvent, KeyboardEvent as ReactKeyboardEvent } from 'react'

import { childEnded } from '../api/types'
import type { SessionStatus } from '../api/types'
import { useSessionNamer } from '../hooks/useSessionLabel'
import { useSwarm } from '../providers/swarm'
import { attentionKindLabels, isActionable } from '../state/attention'
import type { AttentionItem, AttentionKind } from '../state/attention'
import { groupColorStyle, groupMemberCounts } from '../ui/groups'
import { BoltIcon, CloseIcon } from '../ui/icons'
import { GroupDot } from '../ui/GroupDot'
import { oneshotTitle } from '../session/OneshotBadge'
import { SessionContextMenu, useSessionMenu } from '../session/SessionContextMenu'
import { SessionPicker } from '../session/SessionPicker'
import { useAttention, useDrafts } from '../providers/workspace'

// takesGroup reports whether a session can anchor a group drop: listed and
// not ended, the switcher's canDrop rule, so an ended tab never takes one.
export function takesGroup(s: SessionStatus | undefined): boolean {
  return s !== undefined && !childEnded(s.state)
}

interface TileTabStripProps {
  pane: {
    id: string
    tabs: readonly string[]
    active: string
  }
  isFocused: boolean
  // the hovered drop zone for this pane, null when none
  hint: string | null
  // an Alt-held hover marks its target tab as a group drop
  groupHint: boolean
  onActivateTab: (paneId: string, sessionId: string) => void
  onCloseTab: (paneId: string, sessionId: string) => void
  onOpenSession: (sessionId: string, paneId?: string, split?: boolean) => void
  onStartDrag: (ev: ReactDragEvent, sessionId: string, paneId: string) => void
  onAllowDrop: (ev: ReactDragEvent, paneId: string, zone: string) => void
  onDropZone: (ev: ReactDragEvent, paneId: string, zone: string) => void
  onDragEnd: () => void
}

// TileTabStrip is one pane's tab strip: the tablist a11y machine over the
// pane's tabs (arrows walk, Home/End jump, Enter and Space activate through
// the same commit path a click takes), the group dots and badges per tab, and
// the add-session picker. The pane body and drop zones stay with the pane.
export function TileTabStrip({
  pane,
  isFocused,
  hint,
  groupHint,
  onActivateTab,
  onCloseTab,
  onOpenSession,
  onStartDrag,
  onAllowDrop,
  onDropZone,
  onDragEnd,
}: TileTabStripProps) {
  // a tab's group facts lead from its listing row (every group write refreshes
  // it first) with the digest standing in while it lags; the same roster feeds
  // the counts an unnamed dot reports
  const { sessions } = useSwarm()
  const { itemFor } = useAttention()
  const { setGroupDraft } = useDrafts()
  const nameFor = useSessionNamer()
  const { menu, openSessionMenu, closeSessionMenu } = useSessionMenu()
  const listed = useMemo(() => new Map(sessions.map((s) => [s.sessionId, s])), [sessions])
  const groupCounts = useMemo(() => groupMemberCounts(sessions), [sessions])

  // ids tie each tab to the pane body it selects, pane ids are unique in the
  // tree, so twin panes holding one session never collide
  const panelId = `tile-panel-${pane.id}`
  const tabIdFor = (sessionId: string) => `tile-tab-${pane.id}-${sessionId}`

  // A tab badges while its attention rises and it is not the focused view.
  const badgeFor = (sessionId: string): AttentionKind | null => {
    const item: AttentionItem | undefined = itemFor(sessionId)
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

  const drop = (zone: string) => (ev: ReactDragEvent) => {
    ev.preventDefault()
    ev.stopPropagation()
    onDropZone(ev, pane.id, zone)
  }

  return (
    <div
      className="tile-tabs"
      onDragOver={(ev) => onAllowDrop(ev, pane.id, 'strip')}
      onDrop={drop('strip')}
    >
      {/* the tablist wraps only the tabs: the picker stays outside the role
          so it reads as its own control, not a stray tablist child */}
      <div className="tile-tablist" role="tablist" aria-label="Session tabs" onKeyDown={onTabKeys}>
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
              className={`tile-tab ${selected ? 'active' : ''} ${
                groupId !== undefined ? 'grouped' : ''
              } ${!groupHint && hint === `tab:${index}` ? 'drop-before' : ''} ${
                groupTarget ? 'group-target' : ''
              }`}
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
                <span className="tab-oneshot" role="img" aria-label="one-shot" title={oneshotTitle}>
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
                  // focus moves to the tab taking the closed one's place, the
                  // same neighbour a close of the active tab activates; when
                  // the closed tab was the pane's last the pane unmounts and
                  // focus falls to the body
                  const tab = ev.currentTarget.closest('[role="tab"]')
                  const tabs = [
                    ...ev.currentTarget
                      .closest('[role="tablist"]')!
                      .querySelectorAll<HTMLElement>('[role="tab"]'),
                  ]
                  const at = tabs.findIndex((el) => el === tab)
                  const neighbour = tabs[at + 1] ?? tabs[at - 1]
                  neighbour?.focus()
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
      <SessionContextMenu menu={menu} onClose={closeSessionMenu} />
    </div>
  )
}
