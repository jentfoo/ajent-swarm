import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

// Bottom gap still counting as "at the latest row", scrolling above it
// disengages autoscroll and shows the jump pill.
const stickGap = 60

// How long after a user scroll input a scroll event still counts as theirs.
const userScrollWindowMs = 250

// Keys whose press means "scroll away from the latest row".
const scrollAwayKeys = new Set(['ArrowUp', 'PageUp', 'Home'])

interface StickToBottom {
  stuck: boolean
  // setStuck drives the pill and the unread mark, the scroll handler and the
  // find surface both use it
  setStuck: (stuck: boolean) => void
  onScroll: () => void
  jumpToLatest: () => void
  unread: boolean
}

// useStickToBottom owns the transcript's autoscroll: the ResizeObserver that
// re-pins through dynamic row measurement, live text growth and late image
// loads, the user-scroll listeners that decide which scroll events disengage,
// the onScroll rule, the jump pill and the unread mark. `contentRev` is the
// applier's content revision.
export function useStickToBottom(
  scrollRef: RefObject<HTMLDivElement | null>,
  contentRef: RefObject<HTMLDivElement | null>,
  opts: { contentRev: number },
): StickToBottom {
  const stuckRef = useRef(true)
  const lastTopRef = useRef(0) // previous scrollTop, for the direction check
  const userScrollAtRef = useRef(-Infinity) // last user scroll input, perf.now()
  const gutterDragRef = useRef(false) // pointer held down on the scrollbar
  const lastTouchYRef = useRef<number | null>(null) // touch drag direction
  const [showPill, setShowPill] = useState(false)
  // unread marks transcript content that arrived while the view sat unstuck.
  // It rides the applier's content revision, so snapshots, older-history
  // prepends and measurement churn can never raise it; sticking back clears.
  const [unread, setUnread] = useState(false)
  const revRef = useRef(opts.contentRev)

  const setStuck = useCallback((stuck: boolean) => {
    stuckRef.current = stuck
    setShowPill(!stuck)
    if (stuck) setUnread(false) // back at the tail, nothing stays unread
  }, [])

  // One ResizeObserver over the content wrapper and the scroller keeps
  // autoscroll honest through dynamic row measurement, live text growth and
  // late image loads. Watching the scroller matters on phones: each keyboard
  // inset step shrinks it mid-animation, so a stuck view re-pins instead of
  // stranding the tail behind the composer or wherever WebKit's focus
  // reveal pass left it.
  useEffect(() => {
    const el = scrollRef.current
    const content = contentRef.current
    if (!el || !content) return
    const ro = new ResizeObserver(() => {
      if (stuckRef.current) el.scrollTop = el.scrollHeight
    })
    ro.observe(content)
    ro.observe(el)
    el.scrollTop = el.scrollHeight // land on the latest history, not the top
    return () => ro.disconnect()
    // the refs are stable across the view's life, the observer binds once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Only a genuine user scroll disengages autoscroll: the virtualizer's
  // measurement corrections (and this view's own re-pins) also write scrollTop,
  // and a correction can land below the pinned tail mid-burst, which reads as
  // an upward scroll no user made. Wheel-up, a downward finger drag, the
  // scroll-away keys and a classic scrollbar drag mark the scroll events that
  // follow as user-driven. Overlay scrollbar drags (WebKit) fire nothing the
  // page can see, wheel and keys still cover those readers.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const arm = () => {
      userScrollAtRef.current = performance.now()
    }
    const onWheel = (ev: WheelEvent) => {
      if (ev.deltaY < 0) arm()
    }
    const onTouchStart = (ev: TouchEvent) => {
      lastTouchYRef.current = ev.touches[0]?.clientY ?? null
    }
    const onTouchMove = (ev: TouchEvent) => {
      const y = ev.touches[0]?.clientY
      if (y === undefined) return
      if (lastTouchYRef.current !== null && y > lastTouchYRef.current) arm()
      lastTouchYRef.current = y
    }
    const onKey = (ev: KeyboardEvent) => {
      if (scrollAwayKeys.has(ev.key)) arm()
    }
    const onPointerDown = (ev: PointerEvent) => {
      // a scrollbar drag never wheels: classic gutters hit-test into the
      // element, overlay ones are 0 wide and stay uncovered here
      const gutter = el.offsetWidth - el.clientWidth
      if (gutter <= 0) return
      const rect = el.getBoundingClientRect()
      if (ev.clientX < rect.right - gutter) return
      gutterDragRef.current = true
      arm()
    }
    const onPointerUp = () => {
      gutterDragRef.current = false
    }
    el.addEventListener('wheel', onWheel, { passive: true })
    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: true })
    el.addEventListener('keydown', onKey)
    el.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    return () => {
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('keydown', onKey)
      el.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
    }
    // the ref is stable across the view's life, the listeners bind once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    // scroll events while the thumb is held keep the drag's intent fresh
    if (gutterDragRef.current) userScrollAtRef.current = performance.now()
    const userScrolled = performance.now() - userScrollAtRef.current < userScrollWindowMs
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < stickGap
    if (atBottom) {
      setStuck(true)
    } else if (userScrolled && el.scrollTop < lastTopRef.current) {
      setStuck(false)
    }
    lastTopRef.current = el.scrollTop
  }, [scrollRef, setStuck])

  const jumpToLatest = useCallback(() => {
    setStuck(true)
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight // the observer settles measurement
  }, [scrollRef, setStuck])

  // The mount revision is the baseline, so the landing snapshot never reads
  // as new output.
  useEffect(() => {
    if (opts.contentRev === revRef.current) return
    revRef.current = opts.contentRev
    if (!stuckRef.current) setUnread(true)
  }, [opts.contentRev])

  return { stuck: !showPill, setStuck, onScroll, jumpToLatest, unread }
}
