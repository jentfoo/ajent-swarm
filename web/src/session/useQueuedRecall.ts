import { useEffect } from 'react'

import { useLatest } from '../hooks/primitives/useLatest'

import { caretInInput } from '../lib/keys'
import { pressIsUnclaimed } from '../ui/keys'

export interface UseQueuedRecallOptions {
  // onRecall pops the newest queued prompt into the composer, the same guarded
  // call the chip's edit button fires.
  onRecall: () => void
  // canRecall gates claiming the press: with nothing queued, or while a dialog
  // holds input, Alt+ArrowUp stays free for other bindings.
  canRecall: boolean
  // enabled marks the surface the viewer is on, background tile panes stand down.
  enabled?: boolean
}

// useQueuedRecall binds Alt+ArrowUp on a session's viewing surface to
// recalling the newest queued prompt into the composer, ajent's editor
// gesture. The press answers only from an editable target: recall fires while
// composing, which leaves tile mode's Alt+Arrows pane resize untouched
// everywhere else. An open overlay layer keeps every key, a prior
// preventDefault stands, and with nothing queued the press stays unclaimed.
// Touch has no modifier keys, so it never binds there: the chip's edit button
// remains the path.
export function useQueuedRecall({
  onRecall,
  canRecall,
  enabled = true,
}: UseQueuedRecallOptions): void {
  // the listener binds once, reading a mirror of the latest options
  const ref = useLatest({ onRecall, canRecall })

  useEffect(() => {
    if (!enabled) return
    // touch keyboards have no Alt, read per mount so tests can stub the device
    if (window.matchMedia('(pointer: coarse)').matches) return

    const onKey = (ev: KeyboardEvent) => {
      // the chord family is the binding itself, so it rides past the plain
      // chord gate and its claims and compositions refuse here
      if (!pressIsUnclaimed(ev, { overlays: true, allowChords: true })) return
      if (ev.key !== 'ArrowUp' || !ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return
      if (!caretInInput(ev.target)) return // outside the editor, tile resize keeps Alt+Arrows
      const cur = ref.current
      if (!cur.canRecall) return
      ev.preventDefault() // claims the press: workspace bindings stand down
      cur.onRecall()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [enabled, ref])
}
