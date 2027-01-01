import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'

import type { FileSuggestion } from '../api/types'
import { MenuPopover } from './MenuPopover'
import type { CommandDoc } from './commands'

type CompletionMenuProps = {
  anchorRef: RefObject<HTMLElement | null>
  popoverClassName: string
  label: string
  highlight: number
  onClose: () => void
  onHover: (index: number) => void
  onAccept: (index: number) => void
} & ({ kind: 'paths'; entries: FileSuggestion[] } | { kind: 'commands'; entries: CommandDoc[] })

// CompletionMenu renders one completion popover: the @-path suggestions or the
// slash-command list, both the same list of option rows under the field's
// anchor. Stepping past the command menu's fold keeps the highlighted row
// visible, the same guarantee the history search's list gives its cursor.
export function CompletionMenu({
  anchorRef,
  popoverClassName,
  label,
  highlight,
  onClose,
  onHover,
  onAccept,
  kind,
  entries,
}: CompletionMenuProps) {
  const activeRef = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    if (kind === 'commands') activeRef.current?.scrollIntoView({ block: 'nearest' })
  }, [kind, highlight])

  return (
    <MenuPopover
      anchorRef={anchorRef}
      matchWidth
      restoreFocus={false}
      className={popoverClassName}
      onClose={onClose}
    >
      <ul
        className={kind === 'commands' ? 'at-menu slash-menu' : 'at-menu'}
        role="listbox"
        aria-label={label}
      >
        {/* one activation path per row: the prevented pointerdown keeps
            the textarea's caret, click accepts exactly once for touch
            and mouse, and the keyboard stays owned by the textarea's
            key rules */}
        {entries.map((entry, i) => (
          <li key={kind === 'paths' ? (entry as FileSuggestion).path : (entry as CommandDoc).name}>
            <button
              type="button"
              role="option"
              aria-selected={i === highlight}
              className={i === highlight ? 'active' : ''}
              ref={kind === 'commands' && i === highlight ? activeRef : undefined}
              onPointerDown={(ev) => ev.preventDefault()}
              onClick={() => onAccept(i)}
              onMouseEnter={() => onHover(i)}
            >
              {kind === 'paths' ? (
                (entry as FileSuggestion).path
              ) : (
                <>
                  <span className="slash-name">/{(entry as CommandDoc).name}</span>
                  <span className="slash-desc">{(entry as CommandDoc).description}</span>
                </>
              )}
            </button>
          </li>
        ))}
      </ul>
    </MenuPopover>
  )
}
