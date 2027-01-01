import { useEffect } from 'react'
import type { RefObject } from 'react'

import { useLatest } from '../hooks/primitives/useLatest'
import { overlayOpen } from './overlayStack'
import { scrollableUnder } from './scrollable'

interface PullDownOptions {
  // the pull distance that qualifies, in px
  threshold: number
  // 'release' resolves on the seeded finger's lift with no touch left and the
  // deepest pull past the threshold; 'threshold' fires once during the move
  // that crosses it and retires the candidate until the next touchstart
  fire: 'threshold' | 'release'
  // default true
  enabled?: boolean
  onPull: () => void
}

// usePullDown is the one pull-down gesture both mobile surfaces share: while a
// touch scroll sits at the very top, dragging further down past the threshold
// calls onPull. The gesture belongs to a single touch: the seeding finger rides
// its identifier, a second finger landing anywhere voids the candidate, and
// only that same finger's moves steer. A touch that scrolled first stays void
// for its whole life, so only pulls beginning at rest at the top count.
// The gesture stands down behind any open overlay layer, like every other
// page-content binding: nothing seeds while one is open and a release landing
// after one opened never fires. Listeners ride touch events only, so pointer
// scrolling never sees them, and no handler blocks default behavior, so
// normal scrolling is intact.
//
// surface is the ref of the element bounding where gestures may start.
export function usePullDown(surface: RefObject<HTMLElement | null>, opts: PullDownOptions): void {
  const optsRef = useLatest(opts)

  useEffect(() => {
    const el = surface.current
    if (!el) return

    let touchId: number | null = null // tracked finger's identifier, null when idle
    let startY: number | null = null // touchstart clientY of the tracked finger
    let scroller: HTMLElement | null = null
    let furthest = 0 // deepest downward pull of the active gesture
    let scrolled = false // the page moved under the finger; voids the candidate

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
      const { enabled = true } = optsRef.current
      if (!enabled) return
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
      const { threshold, fire, onPull } = optsRef.current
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
      // never resumes from the original start
      if (scroller.scrollTop > 0) scrolled = true
      if (scrolled) return
      const dy = t.clientY - startY
      furthest = Math.max(furthest, dy)
      if (fire === 'threshold' && dy >= threshold) {
        clear() // one fire per touch, the next touchstart seeds afresh
        onPull()
      }
    }
    const end = (ev: TouchEvent) => {
      const { threshold, fire, onPull } = optsRef.current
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
        fire === 'release' &&
        // count: every finger must be up, so the gesture stayed one touch
        ev.touches.length === 0 &&
        !scrolled &&
        furthest >= threshold &&
        // a layer that opened mid-gesture (a long-press rename modal) voids
        // the release, so nothing fires behind one
        !overlayOpen()
      clear()
      if (pulled) onPull()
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
  }, [surface, optsRef])
}
