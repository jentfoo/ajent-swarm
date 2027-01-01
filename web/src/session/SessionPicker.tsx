import { useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'

import type { SessionStatus } from '../api/types'
import { useSwarm } from '../providers/swarm'
import { reachableSession } from '../state/chainable'
import { ListFilter } from '../ui/ListFilter'
import { MenuPopover } from '../ui/MenuPopover'
import { matchesQuery, normalizeQuery } from '../ui/textMatch'

// SessionPicker is the session-opening menu over one trigger button: every
// known session opens through it (a second control splits it into its own
// pane when the surface has panes to split), so several sessions stream side
// by side without touching the keyboard. The pane strip keeps the compact +
// trigger, the empty workspace a labeled one. The menu portals through
// MenuPopover, so a short pane's overflow clipping cannot cut it off, and a
// filter row narrows the rows locally.
export function SessionPicker({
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
