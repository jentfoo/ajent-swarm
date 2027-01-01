import { useCallback, useEffect, useMemo, useRef } from 'react'

// LatestRequest sequences async reads: a new run aborts its predecessor and
// only the newest result commits. Errors propagate to the caller, a superseded
// or aborted run resolves null.
interface LatestRequest {
  // aborts the predecessor, runs fn with a fresh signal; null when superseded
  // or aborted, errors propagate
  run<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T | null>
  // retires any in-flight run so nothing it resolves later commits
  invalidate(): void
}

// useLatestRequest keeps one slot for the newest read. Unmount invalidates,
// so a reply landing after teardown never commits either.
export function useLatestRequest(): LatestRequest {
  const seqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)

  const invalidate = useCallback(() => {
    seqRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
  }, [])

  const run = useCallback(async <T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T | null> => {
    seqRef.current += 1
    const seq = seqRef.current
    abortRef.current?.abort()
    const abort = new AbortController()
    abortRef.current = abort
    try {
      const value = await fn(abort.signal)
      return seq === seqRef.current ? value : null // superseded: the winner owns the slot
    } catch (err) {
      if (seq === seqRef.current) throw err
      return null // superseded or aborted: the winner owns the slot
    } finally {
      if (seq === seqRef.current) abortRef.current = null
    }
  }, [])

  useEffect(() => invalidate, [invalidate])

  // stable identity, so callers may list the handle in effect deps
  return useMemo(() => ({ run, invalidate }), [run, invalidate])
}
