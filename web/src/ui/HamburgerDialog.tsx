import { useState } from 'react'
import type { ReactElement, ReactNode } from 'react'

import { ModalShell } from './ModalShell'
import { SettingsIcon } from './icons'

// HamburgerDialog is the open/close shell both hamburger settings menus
// share: a trigger plus, when open, children in a centered modal so
// edge-of-grid cards keep the menu on page. `label` names trigger and
// dialog, `title` overrides the trigger hover text. The dialog carries a
// visible close beside its Escape convention, pointer users included.
export function HamburgerDialog({
  label,
  title,
  children,
}: {
  label: string
  title?: string
  children: ReactNode
}): ReactElement {
  const [open, setOpen] = useState(false)

  return (
    <>
      <button
        type="button"
        className="icon-btn"
        aria-label={label}
        aria-expanded={open}
        title={title ?? label}
        onClick={() => setOpen(true)}
      >
        <SettingsIcon />
      </button>
      {open && (
        <ModalShell
          className="settings-modal"
          label={label}
          showClose
          onClose={() => setOpen(false)}
        >
          {children}
        </ModalShell>
      )}
    </>
  )
}
