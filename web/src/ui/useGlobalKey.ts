import { useEffect } from 'react'

import { useLatest } from '../hooks/primitives/useLatest'
import { caretInInput } from '../lib/keys'
import { pressIsUnclaimed } from './keys'

interface GlobalKeyOptions {
  enabled?: boolean // default true
  match: (ev: KeyboardEvent) => boolean
  onFire: (ev: KeyboardEvent) => void
  // extra gate after the shared chain, e.g. a topmost-claims stack
  when?: (ev: KeyboardEvent) => boolean
  // default true: preventDefault before onFire, so later bindings stand down
  claim?: boolean
  // default false: stand down while an overlay layer is open
  ignoreOverlays?: boolean
  // default false: stand down while the caret sits in an input
  ignoreEditable?: boolean
}

// useGlobalKey binds one window keydown under the shared guard chain: unclaimed
// plain presses only, then the editable and overlay stand-downs, the caller's
// `when` gate, and finally `match`. The listener binds once and reads the
// latest options through a ref, so re-renders never resubscribe.
export function useGlobalKey(opts: GlobalKeyOptions): void {
  const ref = useLatest(opts)

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const o = ref.current
      if (o.enabled === false) return
      if (!pressIsUnclaimed(ev, { overlays: !o.ignoreOverlays })) return
      if (!o.ignoreEditable && caretInInput(ev.target)) return
      if (o.when !== undefined && !o.when(ev)) return
      if (!o.match(ev)) return
      if (o.claim !== false) ev.preventDefault()
      o.onFire(ev)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [ref])
}
