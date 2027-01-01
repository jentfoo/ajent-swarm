import { useCallback, useMemo, useRef, useState } from 'react'

// InFlight drops overlapping calls: while one runs the next is refused, so a
// double click can never post twice. `run` wraps the common form, `enter`/
// `leave` the manual one where the async work is not a single promise.
interface InFlight {
  busy: boolean
  // drops the call while one is in flight, resolves undefined then
  run<T>(fn: () => Promise<T>): Promise<T | undefined>
  // manual form: enter returns false while one is in flight
  enter(): boolean
  leave(): void
}

// useInFlight guards one async action against overlap. The synchronous flag
// is the truth: repeat presses can land before the state update commits.
export function useInFlight(): InFlight {
  const [busy, setBusy] = useState(false)
  const pendingRef = useRef(false)

  const enter = useCallback(() => {
    if (pendingRef.current) return false
    pendingRef.current = true
    setBusy(true)
    return true
  }, [])

  const leave = useCallback(() => {
    pendingRef.current = false
    setBusy(false)
  }, [])

  const run = useCallback(
    async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
      if (!enter()) return undefined
      try {
        return await fn()
      } finally {
        leave()
      }
    },
    [enter, leave],
  )

  return useMemo(() => ({ busy, run, enter, leave }), [busy, run, enter, leave])
}
