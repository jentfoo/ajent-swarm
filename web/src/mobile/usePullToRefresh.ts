import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

import { overlayOpen } from '../ui/overlayStack'
import { scrollableUnder } from './scrollable'

// pullRefreshPx is how far a downward drag past the top must travel for its
// release to count as a refresh, matched with the transcript's pull-to-latest
// threshold so mobile gestures feel alike.
const pullRefreshPx = 64

// usePullToRefresh is the launcher's pull-down gesture: while a touch scroll
// sits at the very top, dragging further down and releasing past the threshold
// calls onRefresh once. The gesture belongs to a single touch: the seeding
// finger rides its identifier, a second finger landing anywhere voids the
// candidate, and only that same finger lifting with no touch left may release.
// A touch that scrolled first stays void for its whole life, so only pulls
// beginning at rest at the top count.
// The gesture stands down behind any open overlay layer, like every other
// page-content binding: nothing seeds while one is open and a release landing
// after one opened never fires. Overlapping pulls during an in-flight refresh
// are dropped. Listeners ride touch events only, so pointer scrolling never
// sees them, and no handler blocks default behavior, so normal scrolling is
// intact.
//
// surface is the ref of the element bounding where gestures may start, returns
// true from a qualifying release until every refresh settles.
export function usePullToRefresh(
  surface: RefObject<HTMLDivElement | null>,
  onRefresh: () => Promise<void>,
): boolean {
  const [refreshing, setRefreshing] = useState(false)

  // onRefresh rides a ref so re-renders never rebind the listeners
  const onRefreshRef = useRef(onRefresh)
  useEffect(() => {
    onRefreshRef.current = onRefresh
  })

  useEffect(() => {
    const el = surface.current
    if (!el) return

    let touchId: number | null = null // tracked finger's identifier, null when idle
    let startY: number | null = null // touchstart clientY of the tracked finger
    let scroller: HTMLElement | null = null
    let furthest = 0 // deepest downward pull of the active gesture
    let scrolled = false // the page moved under the finger; voids the candidate
    // mirrors refreshing synchronously, so a release landing during an
    // in-flight refresh cannot stack behind a state update
    let busy = false

    const run = async () => {
      if (busy) return
      busy = true
      setRefreshing(true)
      try {
        await onRefreshRef.current()
      } catch {
        // screens report their own failures, the gesture only marks progress
      } finally {
        busy = false
        setRefreshing(false)
      }
    }

    const clear = () => {
      touchId = null
      startY = null
      scroller = null
      furthest = 0
      scrolled = false
    }

    // begin rides window: the surface bounds where a gesture may start, but
    // only a window listener sees a second finger landing outside it
    const begin = (ev: TouchEvent) => {
      if (touchId !== null) {
        // a second finger, inside the surface or not, voids the gesture
        clear()
        return
      }
      // one fresh finger on an unoverlaid page seeds a candidate, anything
      // else (a pinch from the start, any open overlay layer) leaves none
      if (ev.touches.length !== 1 || overlayOpen()) return
      if (!(ev.target instanceof Element) || !el.contains(ev.target)) return
      const t = ev.touches[0]
      clear()
      touchId = t.identifier
      startY = t.clientY
      scroller = scrollableUnder(ev.target)
    }
    const move = (ev: TouchEvent) => {
      if (touchId === null || startY === null || scroller === null) return
      // a multi-touch move voids the candidate like its touchstart would
      if (ev.touches.length !== 1) {
        clear()
        return
      }
      const t = ev.touches[0]
      // only the seeded finger steers, a swapped touch stream voids
      if (t.identifier !== touchId) {
        clear()
        return
      }
      // first scrolled move voids the candidate: returning to the top mid-touch
      // never resumes from the original start (mirrored by TranscriptView)
      if (scroller.scrollTop > 0) scrolled = true
      if (scrolled) return
      const dy = t.clientY - startY
      furthest = Math.max(furthest, dy)
    }
    const end = (ev: TouchEvent) => {
      if (touchId === null) return
      // identity: only the seeded finger's lift resolves the gesture, a
      // foreign finger ending changes nothing (its start already voided).
      // TouchList is index-only in some engines, so scan rather than iterate
      let lifted = false
      for (let i = 0; i < ev.changedTouches.length; i++) {
        if (ev.changedTouches[i].identifier === touchId) {
          lifted = true
          break
        }
      }
      if (!lifted) return
      const pulled =
        // count: every finger must be up, so the gesture stayed one touch
        ev.touches.length === 0 &&
        !scrolled &&
        furthest >= pullRefreshPx &&
        // a layer that opened mid-gesture (a long-press rename modal) voids
        // the release, so no refresh fires behind one
        !overlayOpen()
      clear()
      if (pulled) void run()
    }

    window.addEventListener('touchstart', begin, { passive: true })
    window.addEventListener('touchmove', move, { passive: true })
    window.addEventListener('touchend', end, { passive: true })
    // a canceled touch never became a deliberate release. While tracking, the
    // seeded finger is the only touch alive, so any cancel voids
    window.addEventListener('touchcancel', clear, { passive: true })
    return () => {
      window.removeEventListener('touchstart', begin)
      window.removeEventListener('touchmove', move)
      window.removeEventListener('touchend', end)
      window.removeEventListener('touchcancel', clear)
    }
  }, [surface])

  return refreshing
}
