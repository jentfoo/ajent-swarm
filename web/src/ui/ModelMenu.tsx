import type { ReactElement } from 'react'

import type { CtlState } from '../api/types'
import { ChipMenu } from './ChipMenu'
import { ListFilter } from './ListFilter'
import { ModelMenuItems } from './ModelMenuItems'
import { useModelMenu } from './useModelMenu'

// ModelMenu is the model chip both chat headers render, over the shared
// useModelMenu controller with ModelMenuItems as the body. The pointer class
// picks OverlayMenu against MenuPopover exactly like ModeMenu on the same
// screen, the touch branch keeps the span wrapper the mobile header's
// yielding rules target. The filter row rides the popover's header slot on
// either branch, outside the menu role, and stands down while nothing lists.
export function ModelMenu({
  sessionId,
  snap,
}: {
  sessionId: string
  snap: CtlState
}): ReactElement {
  const menu = useModelMenu(sessionId, snap.model.key)

  const header =
    menu.models.length > 0 ? (
      <div className="menu-filter-row">
        <ListFilter label="Filter models" value={menu.query} onChange={menu.setQuery} autoFocus />
      </div>
    ) : undefined
  const items = (
    <ModelMenuItems
      models={menu.models}
      query={menu.query}
      active={menu.active}
      currentKey={snap.model.key}
      onPick={(key) => void menu.pick(key)}
    />
  )

  return (
    <ChipMenu
      className="model-menu"
      touchClassName="model-chip-wrap"
      menuLabel="Models"
      title="Switch model"
      chipClassName="badge accent model-chip"
      chipLabel={snap.model.short || snap.model.key || 'model'}
      open={menu.open}
      onToggle={() => void menu.toggle()}
      disabled={menu.busy}
      header={header}
    >
      {items}
    </ChipMenu>
  )
}
