import { useEffect } from 'react'

import { useLatest } from './primitives/useLatest'

// usePoll runs fn once on mount and then on a fixed cadence while the tab is
// visible, refreshing immediately when the tab regains focus. Backgrounded
// mobile tabs throttle timers and drop sockets, so hidden ticks are skipped
// unless backgroundMs is set, which keeps a slower cadence alive while hidden
// (what the attention digest needs to raise notifications). A mount that
// starts hidden opens on the background cadence when one is requested, never
// at foreground speed until a visibility change. `enabled` false tears the
// cadence down entirely until it flips back.
export function usePoll(fn: () => void, intervalMs: number, backgroundMs?: number, enabled = true) {
  const ref = useLatest(fn)

  useEffect(() => {
    if (!enabled) return
    let timer: ReturnType<typeof setInterval> | null = null

    const tick = () => {
      if (document.visibilityState === 'visible') {
        ref.current()
        return
      }
      if (backgroundMs !== undefined) ref.current()
    }

    const start = (every: number) => {
      if (timer !== null) clearInterval(timer)
      timer = setInterval(tick, every)
    }

    const cadence = () =>
      document.visibilityState === 'visible' ? intervalMs : (backgroundMs ?? intervalMs)

    const onVisibility = () => {
      if (document.visibilityState === 'visible') tick() // a regained tab refreshes now
      start(cadence())
    }

    tick() // initial load must not wait out the first interval
    start(cadence()) // a hidden mount opens on the background cadence
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      if (timer !== null) clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [ref, intervalMs, backgroundMs, enabled])
}
