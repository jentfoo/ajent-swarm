import { useEffect, useMemo, useState } from 'react'

import { nextNoticeAt, noticeEligible } from '../state/attention'
import type { AttentionItem } from '../state/attention'

// useNotices is the notice surfaces' view of the needs queue (the tab title
// count and the notification bridge), dwell-gated. The digest keeps its
// identity across unchanged polls, so nothing brings an aged item along on
// its own; the hook keeps its own clock and arms one timer for the first
// waiting dwell boundary. Hidden-tab timer throttling (worst case ~1 min) is
// on par with the old 30 s background poll.
export function useNotices(needs: readonly AttentionItem[]): AttentionItem[] {
  const [now, setNow] = useState(() => Date.now())

  const notices = useMemo(() => needs.filter((item) => noticeEligible(item, now)), [needs, now])

  const nextAt = nextNoticeAt(needs, now)
  useEffect(() => {
    if (nextAt === undefined) return
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, nextAt - Date.now()))
    return () => clearTimeout(timer)
  }, [nextAt])

  // a fresh digest landing an already-aged item reads ineligible for one
  // render under the stale clock, then the zero-delay timer corrects it
  return notices
}
