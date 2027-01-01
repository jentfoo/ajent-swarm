import { useRef, useState } from 'react'
import type { RefObject } from 'react'

import { useLatest } from '../hooks/primitives/useLatest'
import { usePullDown } from './usePullDown'

// pullRefreshPx is how far a downward drag past the top must travel for its
// release to count as a refresh, matched with the transcript's pull-to-latest
// threshold so mobile gestures feel alike.
const pullRefreshPx = 64

// usePullToRefresh is the launcher's pull-down gesture on the shared pull
// primitive: dragging down past the threshold and releasing calls onRefresh
// once, returning true from a qualifying release until every refresh settles.
// Overlapping pulls during an in-flight refresh are dropped.
export function usePullToRefresh(
  surface: RefObject<HTMLDivElement | null>,
  onRefresh: () => Promise<void>,
): boolean {
  const [refreshing, setRefreshing] = useState(false)

  // onRefresh rides a ref so re-renders never rebind the listeners
  const onRefreshRef = useLatest(onRefresh)

  // mirrors refreshing synchronously, so a release landing during an
  // in-flight refresh cannot stack behind a state update
  const busyRef = useRef(false)

  usePullDown(surface, {
    threshold: pullRefreshPx,
    fire: 'release',
    enabled: !refreshing,
    onPull: () => {
      if (busyRef.current) return
      busyRef.current = true
      setRefreshing(true)
      void onRefreshRef
        .current()
        .catch(() => {
          // screens report their own failures, the gesture only marks progress
        })
        .finally(() => {
          busyRef.current = false
          setRefreshing(false)
        })
    },
  })

  return refreshing
}
