import type { ReactElement } from 'react'

import { HamburgerDialog } from '../ui/HamburgerDialog'
import { GlobalSettingsFields } from '../ui/GlobalSettingsFields'

// GlobalSettingsMenu is the top-bar hamburger: swarm's own settings, which
// need no session behind them. Per-session agent settings moved into the chat
// header and session cards, where the session they edit is the one on screen.
export function GlobalSettingsMenu(): ReactElement {
  return (
    <HamburgerDialog label="Global settings">
      <h3 className="modal-title">Global settings</h3>
      <GlobalSettingsFields />
    </HamburgerDialog>
  )
}
