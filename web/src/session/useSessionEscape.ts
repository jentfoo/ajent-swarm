import { useInterruptStream } from './useInterruptStream'
import { useRewindGesture } from './useRewindGesture'
import type { SessionPhase } from '../stream/swarmStream'

interface UseSessionEscapeOptions {
  sessionId: string
  // a running turn owns Escape: the interrupt takes it, the rewind disarms
  working: boolean
  // a one-shot's Escape stands down, ending the run stays a button's job
  oneshot: boolean
  phase: SessionPhase
  // an open dialog owns Escape for its own answer path
  dialogs: number
  // enabled marks the surface the viewer is on: background tile panes and
  // other screens leave the keys alone, one-shots gate inside
  enabled?: boolean
  // the double-Esc gesture's fire, the rewind picker's opener. Absent (mobile)
  // the gesture stays unbound: a press claimed for nothing would eat the
  // surface's own Escape handling
  onRewind?: () => void
}

// useSessionEscape is the one place a session surface partitions Escape:
// while a turn runs it interrupts, two presses at rest open the rewind picker
// when the host passed onRewind, and a not-idle press belongs to whichever
// meaning owns the moment. The complementary predicates live here so no host
// can bind one half without the other.
export function useSessionEscape(opts: UseSessionEscapeOptions): {
  interrupt: () => void
  stopBusy: boolean
} {
  const { interrupt, inFlight: stopBusy } = useInterruptStream({
    sessionId: opts.sessionId,
    busy: opts.working,
    // a one-shot's Escape stands down with the binding, ending the run stays
    // a button's job; the returned interrupt fire checks only busy, so the
    // composer's Stop still works on a one-shot
    enabled: (opts.enabled ?? true) && !opts.oneshot,
  })
  useRewindGesture({
    idle: !opts.oneshot && !opts.working && opts.dialogs === 0 && opts.phase === 'live',
    onRewind: opts.onRewind ?? (() => {}),
    // no fire, no binding: the pair would only claim the press
    enabled: (opts.enabled ?? true) && opts.onRewind !== undefined,
  })
  return { interrupt, stopBusy }
}
