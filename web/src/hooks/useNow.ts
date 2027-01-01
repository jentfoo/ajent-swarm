import { useState } from 'react'

import { usePoll } from './usePoll'

// useNow ticks a Date.now snapshot every intervalMs while the tab is visible,
// so relative labels stay honest even when nothing else re-renders. Hidden
// tabs stop ticking and a visible return refreshes at once, and `enabled`
// false holds the snapshot still. Labels need no per-second freshness, so
// callers pass a coarse interval.
export function useNow(intervalMs: number, enabled = true): number {
  const [now, setNow] = useState(() => Date.now())
  usePoll(() => setNow(Date.now()), intervalMs, undefined, enabled)
  return now
}
