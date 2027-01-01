import { useEffect, useRef } from 'react'

import { useLatest } from '../hooks/primitives/useLatest'

import { overlayOpen } from '../ui/overlayStack'
import { useGlobalKey } from '../ui/useGlobalKey'
// rewindWindowMs is how close two idle Escapes must be to read as the rewind
// gesture, matching ajent's TUI double-Esc window.
const rewindWindowMs = 400

export interface UseRewindGestureOptions {
  // idle gates the gesture to a session at rest, the caller decides whether a
  // running turn, a spinner, a pending dialog or an unreachable stream keeps it
  idle: boolean
  onRewind: () => void
  // enabled marks the surface the viewer is on: background tile panes and
  // other screens leave the keys alone
  enabled?: boolean
}

// useRewindGesture binds ajent's idle rewind gesture on a session's viewing
// surface: two plain Escapes inside the window fire `onRewind`, the picker's
// opener. The first press stays unclaimed, so every single-Esc meaning keeps
// working, only the second press is claimed, and only while nothing else owns
// Escape: an open overlay layer keeps it, a claim another listener already
// made stands, and a not-idle press belongs to the interrupt. Any other key
// ends the armed window, so a stray press never rewinds later.
export function useRewindGesture({
  idle,
  onRewind,
  enabled = true,
}: UseRewindGestureOptions): void {
  // the key listener binds once, every decision below reads this mirror
  const ref = useLatest({ idle, onRewind })
  // the clock reading of the first eligible Esc, null while unarmed
  const armedRef = useRef<number | null>(null)

  useGlobalKey({
    enabled,
    ignoreEditable: true,
    // overlays answer the chain themselves: the gesture only stands down to
    // keep the armed window honest, so it watches every press
    ignoreOverlays: true,
    match: () => true,
    claim: false,
    onFire: (ev) => {
      if (ev.key !== 'Escape') {
        armedRef.current = null // any other key ends the window
        return
      }
      // an open overlay owns Escape: the press disarms instead of arming
      if (overlayOpen()) {
        armedRef.current = null
        return
      }
      const cur = ref.current
      if (!cur.idle) {
        armedRef.current = null // mid-turn Escape interrupts, never rewinds
        return
      }
      const armed = armedRef.current
      if (armed !== null && Date.now() - armed <= rewindWindowMs) {
        armedRef.current = null
        ev.preventDefault() // claims the press: workspace Escape stands down
        cur.onRewind()
        return
      }
      armedRef.current = Date.now() // a lone Esc arms; the next key decides
    },
  })

  // an unbound surface keeps no half pair
  useEffect(() => {
    if (!enabled) return
    return () => {
      armedRef.current = null
    }
  }, [enabled])
}
