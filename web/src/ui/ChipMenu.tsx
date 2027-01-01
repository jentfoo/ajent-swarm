import { useRef } from 'react'
import type { ReactElement, ReactNode } from 'react'

import { useMediaQuery } from './useMediaQuery'
import { MenuPopover } from './MenuPopover'
import { OverlayMenu } from './OverlayMenu'

// ChipMenu is the badge-chip trigger both header menus share: the disclosure
// attributes, the touch fork between the overlay menu (platform back closes
// it) and the anchored popover, and the wrapper element. The items render
// through `children` and `header` rides inside the popover, so the menu bodies
// stay the caller's.
export function ChipMenu({
  menuLabel,
  title,
  className,
  touchClassName,
  chipClassName,
  chipLabel,
  open,
  onToggle,
  disabled,
  header,
  children,
}: {
  menuLabel: string
  title?: string
  className: string
  // the touch wrapper swaps element and class; absent keeps the fine layout
  touchClassName?: string
  chipClassName?: string
  chipLabel: ReactNode
  open: boolean
  onToggle: () => void
  disabled?: boolean
  header?: ReactNode
  children: ReactNode
}): ReactElement {
  const chipRef = useRef<HTMLButtonElement>(null)
  // read live rather than at import: tests stub the pointer class per render
  const touch = useMediaQuery('(pointer: coarse)')
  const chip = (
    <button
      ref={chipRef}
      type="button"
      className={chipClassName}
      disabled={disabled}
      title={title}
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={onToggle}
    >
      {chipLabel}
    </button>
  )
  if (touch) {
    return (
      <span className={touchClassName ?? className}>
        {chip}
        {open && (
          <OverlayMenu anchorRef={chipRef} label={menuLabel} header={header} onClose={onToggle}>
            {children}
          </OverlayMenu>
        )}
      </span>
    )
  }
  return (
    <div className={className}>
      {chip}
      {open && (
        <MenuPopover
          anchorRef={chipRef}
          role="menu"
          aria-label={menuLabel}
          className="menu card"
          header={header}
          onClose={onToggle}
        >
          {children}
        </MenuPopover>
      )}
    </div>
  )
}
