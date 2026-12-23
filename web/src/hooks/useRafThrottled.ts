import { useEffect, useRef, useState } from 'react'

// useRafThrottled commits at most one value per animation frame, so a stream
// of high-frequency updates (streaming deltas) re-renders a consumer at most
// once per paint instead of once per event. A pending frame is never canceled
// by a newer value, it picks up the latest, so a continuous stream commits at
// frame rate instead of starving.
export function useRafThrottled<T>(value: T): T {
  const [committed, setCommitted] = useState(value)
  const latest = useRef(value)
  const frame = useRef<number | null>(null)

  useEffect(() => {
    latest.current = value
    if (frame.current !== null) return // the pending commit picks this value up
    let fired = false
    const id = requestAnimationFrame(() => {
      fired = true
      frame.current = null
      setCommitted(latest.current)
    })
    // sync frames (test stubs) already reset the ref, re-arming the dead id
    // would wedge every later commit behind a pending frame that never comes
    if (!fired) frame.current = id
  }, [value])

  // unmount only: a newer value must not cancel its own pending commit
  useEffect(() => {
    return () => {
      if (frame.current !== null) {
        cancelAnimationFrame(frame.current)
        frame.current = null
      }
    }
  }, [])

  return committed
}
