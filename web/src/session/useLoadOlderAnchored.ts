import { useCallback, useLayoutEffect, useRef, useState } from 'react'

import type { DerivedBlock } from '../state/derive'
import type { LoadOlderResult } from '../stream/sessionStore'

interface LoadOlderAnchored {
  load: () => void
  // a page in flight, gated synchronously so a rapid double activation cannot
  // request the same cursor twice
  pending: boolean
  // why the last load-older attempt failed, a retry that answers clears it
  error: string
}

// useLoadOlderAnchored owns the older-history read: loading prepends rows, so
// the previously-first block is anchored and the view restores to it instead
// of jumping, autoscroll disengages while reading, and a dry or failed page
// drops the anchor instead of letting it fire later. `settle` runs after every
// restore attempt and after a dry or failed page, so a caller whose scroll
// never fires (a transcript shorter than the viewport) re-sticks.
export function useLoadOlderAnchored({
  loadOlder,
  blocks,
  virtualizer,
  setStuck,
  settle,
}: {
  loadOlder: () => Promise<LoadOlderResult>
  blocks: DerivedBlock[]
  virtualizer: { scrollToIndex: (idx: number, opts: { align: 'start' | 'center' }) => void }
  setStuck: (stuck: boolean) => void
  settle: () => void
}): LoadOlderAnchored {
  const anchorRef = useRef<string | null>(null)
  // Why the last load-older attempt failed, a retry that answers clears it.
  const [loadError, setLoadError] = useState('')
  // The in-flight older-page read, gated synchronously so a rapid double
  // activation cannot request the same cursor twice.
  const [loadPending, setLoadPending] = useState(false)
  const loadPendingRef = useRef(false)

  const loadOlderAnchored = useCallback(async () => {
    if (loadPendingRef.current) return
    loadPendingRef.current = true
    setLoadPending(true)
    anchorRef.current = blocks[0]?.id ?? null
    setStuck(false)
    try {
      const result = await loadOlder()
      if (result.kind !== 'loaded') {
        // no page is landing, a failure paints its reason until a retry answers
        anchorRef.current = null
        settle()
      }
      setLoadError(result.kind === 'failed' ? result.message : '')
    } finally {
      loadPendingRef.current = false
      setLoadPending(false)
    }
  }, [blocks, loadOlder, setStuck, settle])

  const load = useCallback(() => {
    void loadOlderAnchored()
  }, [loadOlderAnchored])

  useLayoutEffect(() => {
    if (anchorRef.current === null) return
    // only a landed page moves the first block; churn between the click and
    // the reply keeps the anchor waiting
    if (blocks[0]?.id === anchorRef.current) return
    const id = anchorRef.current
    anchorRef.current = null
    // Block indexes are what the virtualizer scrolls by, chain positions skip
    // entries that derive to no block.
    const idx = blocks.findIndex((b) => b.id === id)
    if (idx > 0) virtualizer.scrollToIndex(idx, { align: 'start' })
    settle()
  }, [blocks, virtualizer, settle])

  return { load, pending: loadPending, error: loadError }
}
