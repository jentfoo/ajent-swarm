import { useLayoutEffect, useRef } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'

import type { SplitDirection } from '../state/tileTree'

// Divider drags to resize its split: the pointer position within the split's
// box becomes the ratio. One pointer owns the gesture, a second contact
// never adopts the drag or its capture and only the owner's release ends it.
// The gesture rides pointer capture on the divider itself instead of window
// listeners, so a release, a pointercancel (a browser or system gesture
// stealing the pointer) or this node unmounting mid-drag can never leave a
// resize behind that later pointer movement keeps feeding.
// Moves coalesce into one commit per animation frame, so a drag re-renders
// the tile tree at display rate instead of once per pointermove.
export function TileDivider({
  dir,
  splitId,
  onResize,
}: {
  dir: SplitDirection
  splitId: string
  onResize: (splitId: string, ratio: number) => void
}) {
  // null while idle, the box is fixed at drag start and the latest pointer
  // position rides along, one frame per paint commits it
  const dragRef = useRef<{ pointerId: number; rect: DOMRect; x: number; y: number } | null>(null)
  // the frame carrying the pending commit, null when nothing is pending
  const frameRef = useRef<number | null>(null)

  const commitRatio = () => {
    frameRef.current = null
    const drag = dragRef.current
    if (!drag) return
    const ratio =
      dir === 'row'
        ? (drag.x - drag.rect.left) / drag.rect.width
        : (drag.y - drag.rect.top) / drag.rect.height
    onResize(splitId, ratio)
  }

  const onPointerDown = (ev: ReactPointerEvent<HTMLDivElement>) => {
    // only a primary contact starts a resize, and a live one never adopts
    // another pointer: the owner's release must stay the ending
    if (!ev.isPrimary || dragRef.current !== null) return
    const box = ev.currentTarget.parentElement
    if (!box) return
    ev.preventDefault()
    ev.currentTarget.setPointerCapture(ev.pointerId)
    dragRef.current = {
      pointerId: ev.pointerId,
      rect: box.getBoundingClientRect(),
      x: ev.clientX,
      y: ev.clientY,
    }
  }

  const onPointerMove = (ev: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== ev.pointerId) return // another pointer's noise
    drag.x = ev.clientX
    drag.y = ev.clientY
    if (frameRef.current === null) frameRef.current = requestAnimationFrame(commitRatio)
  }

  // a release, a cancel and a lost capture all end the drag exactly alike:
  // the ratio stays wherever the last applied move put it
  const endDrag = (ev: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== ev.pointerId) return
    if (frameRef.current === null) {
      dragRef.current = null // no move pending: the last frame landed
      return
    }
    cancelAnimationFrame(frameRef.current)
    commitRatio() // the ending lands the final ratio now, not a frame later
    dragRef.current = null
  }

  // a pending frame re-arms on every render, so it always commits against the
  // freshest tree; the always-registered cleanup keeps one from ever firing
  // after this divider unmounts mid-gesture
  useLayoutEffect(() => {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current)
      frameRef.current = requestAnimationFrame(commitRatio)
    }
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
    }
  })

  return (
    <div
      className={`tile-divider ${dir === 'row' ? 'v' : 'h'}`}
      role="separator"
      aria-orientation={dir === 'row' ? 'vertical' : 'horizontal'}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
    />
  )
}
