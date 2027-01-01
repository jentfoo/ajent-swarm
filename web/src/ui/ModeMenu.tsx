import { useCallback, useState } from 'react'

import { describeError } from '../api/errors'
import { useToastFn } from '../ui/toastContext'
import { sessions as sessionAPI } from '../api/endpoints'
import { useInFlight } from '../hooks/primitives/useInFlight'
import { ChipMenu } from './ChipMenu'

// The permission gate's fixed upstream vocabulary, mode.set refuses anything
// else. Order matches ajent's own cycle so the menu reads as a progression.
const permissionModes = ['allow-read', 'auto', 'auto+write', 'allow-all', 'block-all']

// ModeMenu picks the permission level straight from the fixed upstream
// vocabulary through mode.set. A session without a gate hides the menu.
// The reply names the gate now in effect, so onApplied applies it to the local
// state instead of trusting the permission event to arrive. Re-selecting the
// current mode still requests: that is what repairs a stale chip.
// Coarse pointers bind the open menu to history, so platform back closes it
// instead of leaving the session, fine pointers keep MenuPopover alone, where
// browser back belongs to navigation.
export function ModeMenu({
  sessionId,
  mode,
  onApplied,
}: {
  sessionId: string
  mode: string
  onApplied?: (mode: string) => void
}) {
  const [open, setOpen] = useState(false)
  const onToast = useToastFn()
  const flight = useInFlight()

  const pick = useCallback(
    async (next: string) => {
      if (!flight.enter()) return
      try {
        const res = await sessionAPI.setMode(sessionId, next)
        onApplied?.(res.mode ?? '')
        setOpen(false)
      } catch (err) {
        onToast(describeError(err, 'Mode change refused.'), 'error')
      } finally {
        flight.leave()
      }
    },
    [flight, sessionId, onToast, onApplied],
  )

  if (mode === '') return null // no gate exists on this session

  // one item list feeds either surface's popover: the current mode is the
  // checked radio, its badge the visual twin
  const items = permissionModes.map((m) => (
    <button
      key={m}
      type="button"
      role="menuitemradio"
      aria-checked={m === mode}
      onClick={() => void pick(m)}
    >
      {m}
      {m === mode && <span className="badge ok">current</span>}
    </button>
  ))

  return (
    <ChipMenu
      className="model-menu"
      menuLabel="Permission mode"
      title="Permission mode"
      chipClassName="badge mode-chip"
      chipLabel={<>mode: {mode}</>}
      open={open}
      onToggle={() => setOpen((v) => !v)}
      disabled={flight.busy}
    >
      {items}
    </ChipMenu>
  )
}
