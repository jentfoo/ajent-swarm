import { useState } from 'react'

// useStableValue holds the render-time adjustment pattern: `next` is computed
// every render, committed only when `same` says it changed, and the adjusted
// value returns immediately so the change paints this very render. A value
// whose derivation runs hot but whose contents rarely change (a live tool
// list keyed on membership, say) keeps one identity across the noisy renders.
export function useStableValue<T>(next: T, same: (prev: T, next: T) => boolean): T {
  const [current, setCurrent] = useState(next)
  if (!same(current, next)) {
    setCurrent(next)
    return next
  }
  return current
}
