import { useEffect, useState } from 'react'
import type { RefObject } from 'react'

// maxRows and minRows bound the autosize cap, capShare of the visible viewport
// in line boxes picking the count between them: a tall window keeps every row,
// a phone with its keyboard open leaves the transcript the rest.
const maxRows = 12
const minRows = 4
const capShare = 0.3

// fallbackRowPx degrades the cap when computed styles are unreadable: the
// coarse-pointer line box (16px font x 1.5), today's constant.
const fallbackRowPx = 24

// viewportHeight reports the height the field can be seen in: the visual
// viewport excludes a phone keyboard, innerHeight stands in without one.
function viewportHeight(): number {
  return window.visualViewport?.height ?? window.innerHeight
}

// useAutosizeRows grows a textarea with its draft, capped against the visible
// viewport. Returns whether the cap engaged, the capped class switching the
// field's own overflow on.
export function useAutosizeRows(
  areaRef: RefObject<HTMLTextAreaElement | null>,
  autosize: boolean,
  shown: string,
): { capped: boolean } {
  // The cap rides the real line box and the visible viewport, both re-read on
  // resize. A phone's visual viewport shrinks under the keyboard and pans while
  // the caret scrolls, so its resize and scroll events re-measure too, and an
  // unreadable line box degrades to fallbackRowPx.
  const [rowPx, setRowPx] = useState(fallbackRowPx)
  const [viewportPx, setViewportPx] = useState(viewportHeight)
  useEffect(() => {
    if (!autosize) return
    const el = areaRef.current
    if (!el) return
    const measure = () => {
      const px = Number.parseFloat(window.getComputedStyle(el).lineHeight)
      if (Number.isFinite(px) && px > 0) setRowPx(px)
      setViewportPx(viewportHeight())
    }
    measure()
    const vv = window.visualViewport
    window.addEventListener('resize', measure)
    vv?.addEventListener('resize', measure)
    vv?.addEventListener('scroll', measure)
    return () => {
      window.removeEventListener('resize', measure)
      vv?.removeEventListener('resize', measure)
      vv?.removeEventListener('scroll', measure)
    }
  }, [autosize, areaRef])
  const rowCap = Math.min(maxRows, Math.max(minRows, Math.floor((viewportPx * capShare) / rowPx)))

  // Autosize with what the textarea displays, capped at rowCap line boxes. Past
  // the cap the height stays there and the field scrolls inside instead of the
  // transcript yielding, the capped class switching that overflow on. The class
  // rides the deps too, so a classic scrollbar appearing or leaving re-measures
  // under the width the text actually has.
  const [capped, setCapped] = useState(false)
  useEffect(() => {
    if (!autosize) return
    const el = areaRef.current
    if (!el) return
    el.style.height = 'auto'
    const capPx = rowCap * rowPx
    el.style.height = `${Math.min(el.scrollHeight, capPx)}px`
    setCapped(el.scrollHeight > capPx)
  }, [autosize, areaRef, shown, rowPx, rowCap, capped])

  return { capped }
}
