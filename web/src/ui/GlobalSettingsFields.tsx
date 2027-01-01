import type { ReactElement } from 'react'

import { AutoGroupToggle } from './AutoGroupToggle'
import { GlobalModelSelects } from './GlobalModelSelects'

// GlobalSettingsFields is the swarm-level settings block every settings
// surface renders: the auto-group toggle, the shared model and tool selects,
// and the pointer to the per-session settings.
export function GlobalSettingsFields(): ReactElement {
  return (
    <>
      <AutoGroupToggle />
      <GlobalModelSelects />
      <p className="muted" style={{ margin: 0, fontSize: 'var(--fs-small)' }}>
        Per-session agent settings live in each session's actions menu.
      </p>
    </>
  )
}
