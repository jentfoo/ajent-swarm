import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, HTMLAttributes, ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'

import { overlayEnter, overlayLeave, overlayTopmost } from './overlayStack'

// Space between the trigger's box and the menu.
const anchorGap = 4
// Viewport margin a clamped menu always keeps.
const edgeMargin = 8

// One shared answer to "was the last input a key press": a menu opened with
// Enter may move focus into its items, one opened by a tap never steals the
// pointer. Capture listeners track it, so every press counts wherever it
// lands, claimed or not. openedWithKeyboard exposes the flag at mount time to
// menu bodies, so touch menus can still autofocus for a hardware-keyboard
// open while a tap waits for a deliberate focus.
let lastInputWasKeyboard = false
window.addEventListener(
  'keydown',
  () => {
    lastInputWasKeyboard = true
  },
  true,
)
window.addEventListener(
  'pointerdown',
  () => {
    lastInputWasKeyboard = false
  },
  true,
)

export function openedWithKeyboard(): boolean {
  return lastInputWasKeyboard
}

interface Placement {
  left: number
  top: number
  minWidth?: number
  // the layer's own width basis: matchWidth pins it to the trigger, otherwise
  // content-sized
  width?: number
  // the usable viewport width placement sized against, so the rendered layer
  // caps to the same box
  maxWidth: number
  // present only when the menu is taller than the usable viewport, so the
  // layer can scroll inside the space placement left it
  maxHeight?: number
}

interface Box {
  top: number
  bottom: number
  left: number
  right: number
}

// visibleViewport is the on-screen region in fixed coordinates: the visual
// viewport's box when one exists, else the whole layout viewport at the
// origin. The offsets matter because fixed elements position against the
// layout viewport, while keyboards and floating chrome shrink and pan the
// visual one the user actually sees.
function visibleViewport(): Box {
  const vv = window.visualViewport
  if (!vv) {
    return { top: 0, left: 0, bottom: window.innerHeight, right: window.innerWidth }
  }
  return {
    top: vv.offsetTop,
    left: vv.offsetLeft,
    bottom: vv.offsetTop + vv.height,
    right: vv.offsetLeft + vv.width,
  }
}

// placeMenu computes fixed coordinates for one popover against a trigger box:
// below when the space there fits, flipped above when only that side does,
// then clamped into the usable viewport box, so an anchor scrolled out of
// view still leaves the menu on screen. Both dimensions cap to that viewport
// first, so placement always sizes the box that renders. A menu fitting
// neither side pins to whichever edge leaves more room, and one taller than
// the usable viewport also comes back capped so it scrolls inside the space
// instead of spilling under a keyboard.
export function placeMenu(
  anchor: Box,
  size: { width: number; height: number },
  viewport: Box,
  align: 'left' | 'right',
): Placement {
  const cap = Math.max(0, viewport.bottom - viewport.top - 2 * edgeMargin)
  const height = Math.min(size.height, cap)
  // capping width before placing breaks the cycle where a row wider than the
  // viewport grows the shrink-to-fit space its own left placement grants it
  const widthCap = Math.max(0, viewport.right - viewport.left - 2 * edgeMargin)
  const width = Math.min(size.width, widthCap)

  // the capped width keeps the clamp bounds ordered, so one expression covers
  // the preferred spot, edge overflow and an anchor offscreen entirely
  const preferred = align === 'right' ? anchor.right - width : anchor.left
  const left = Math.max(
    viewport.left + edgeMargin,
    Math.min(preferred, viewport.right - edgeMargin - width),
  )

  const belowSpace = viewport.bottom - anchor.bottom - anchorGap
  const aboveSpace = anchor.top - viewport.top - anchorGap
  // hang below when the space fits, flip above when only that side does,
  // otherwise pin against the roomier edge
  const below = height <= belowSpace || (height > aboveSpace && belowSpace >= aboveSpace)
  let top = below ? anchor.bottom + anchorGap : anchor.top - anchorGap - height
  // the flip picks a side, the clamp keeps the choice on screen when the
  // anchor itself is not
  top = Math.max(viewport.top + edgeMargin, Math.min(top, viewport.bottom - edgeMargin - height))
  // <= keeps a just-capped remeasure stable instead of oscillating
  return { left, top, maxWidth: widthCap, maxHeight: cap <= size.height ? cap : undefined }
}

type MenuPopoverProps = {
  anchorRef: RefObject<HTMLElement | null>
  onClose: () => void
  align?: 'left' | 'right'
  // stretch the layer to the trigger's width, so composer popovers stay as
  // wide as the field they open from
  matchWidth?: boolean
  // leave focus wherever closing left it, for blur-closed layers
  restoreFocus?: boolean
  // header renders inside the positioned layer but above the role element, so
  // a filter row never counts as a menu child
  header?: ReactNode
} & Omit<HTMLAttributes<HTMLDivElement>, 'onClose'>

// itemSelector lists every role the key navigation treats as an item: plain
// items plus the single-select radio and checkbox widgets.
const itemSelector = '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]'

// enabledItems lists a menu layer's item elements in DOM order, disabled
// entries excluded; headings and filter rows never carry an item role.
function enabledItems(menu: HTMLElement): HTMLElement[] {
  return Array.from(menu.querySelectorAll<HTMLElement>(itemSelector)).filter(
    (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-disabled') !== 'true',
  )
}

// MenuPopover portals children into document.body as a fixed layer anchored to
// the trigger in `anchorRef`, so no ancestor's overflow clipping can cut it
// off. Placement flips above or clamps into the usable visual viewport, so an
// open keyboard cannot hide the layer, and a menu taller than the space comes
// back height-capped with a scroll. Sizing caps width and height to the same
// viewport placement measures, so an oversized menu positions by the box that
// paints. It follows the trigger on scroll, resize and any layout shift while
// open, registers with ui/overlayStack for its lifetime, and closes on a plain
// Escape or an outside pointerdown: only the
// topmost of stacked popovers answers Escape, and a press another listener
// already claimed is left alone on either path. Closing returns focus to
// the element focused at open.
// The layer enters through .pop-fade, an opacity-only fade: a transform would
// move the box mount measurement reads.
//
// The layer is two boxes: the outer carries placement, the caller's className
// (card and scroll styling) and the measurement, the inner carries the role
// with the rest of the caller's attributes and the items. `header` sits between
// the two, inside the measured layer but outside the role subtree.
//
// Layers carrying role="menu" also drive their items: keyboard opens move
// focus to the current or first enabled item (pointer opens never steal),
// arrows and Home/End walk among enabled items, and Tab dismisses whenever
// the browser's walk would strand focus behind the visible menu -- the one
// native walk inside the layer is a forward Tab from the header filter onto
// enabled items. Children keep their own menu markup, only placement and
// these keys live here.
export function MenuPopover({
  anchorRef,
  onClose,
  align = 'left',
  matchWidth = false,
  restoreFocus = true,
  role,
  className,
  style,
  header,
  children,
  ...rest
}: MenuPopoverProps) {
  const [placement, setPlacement] = useState<Placement | null>(null)
  // captured once at first render on purpose: the trigger holds focus while
  // opening, and this is the element closing hands it back to. restoreFocus
  // false captures nothing, so a blur-closed layer never steals the caret.
  const [restoreTarget] = useState(() =>
    restoreFocus ? (document.activeElement as HTMLElement | null) : null,
  )
  const menuRef = useRef<HTMLDivElement>(null)

  const measure = useCallback(() => {
    const anchor = anchorRef.current
    const menu = menuRef.current
    if (!anchor || !menu) return
    const trigger = anchor.getBoundingClientRect()
    const box = menu.getBoundingClientRect()
    const viewport = visibleViewport()
    setPlacement((prev) => {
      // a matchWidth layer renders at the trigger's width whatever its content
      // measured, so that is the width placement must assume
      const next = placeMenu(
        trigger,
        { width: matchWidth ? trigger.width : box.width, height: box.height },
        viewport,
        align,
      )
      // a trigger wider than the usable box still renders capped, so the
      // pinned width is the capped one placement sized against
      const matched = matchWidth ? Math.min(trigger.width, next.maxWidth) : undefined
      // identical coordinates skip the render a scroll tick would cause
      return prev?.left === next.left &&
        prev?.top === next.top &&
        prev?.maxHeight === next.maxHeight &&
        prev?.maxWidth === next.maxWidth &&
        prev.minWidth === matched &&
        prev.width === matched
        ? prev
        : { ...next, minWidth: matched, width: matched }
    })
  }, [anchorRef, align, matchWidth])

  useLayoutEffect(() => {
    measure()
  }, [measure])

  useEffect(() => {
    window.addEventListener('resize', measure)
    // capture: ancestor scroll containers move the anchor without a window scroll
    window.addEventListener('scroll', measure, true)
    // the keyboard and floating browser chrome resize and pan the visual
    // viewport while the layout one holds still
    const vv = window.visualViewport
    vv?.addEventListener('resize', measure)
    vv?.addEventListener('scroll', measure)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
      vv?.removeEventListener('resize', measure)
      vv?.removeEventListener('scroll', measure)
    }
  }, [measure])

  useEffect(() => {
    const anchor = anchorRef.current
    if (!anchor) return
    // pane drags and layout shifts move the anchor with no scroll or resize
    // event at all: sample its box every frame while open
    let last = anchor.getBoundingClientRect()
    const tick = () => {
      const box = anchor.getBoundingClientRect()
      if (
        box.top !== last.top ||
        box.left !== last.left ||
        box.bottom !== last.bottom ||
        box.right !== last.right
      ) {
        last = box
        measure()
      }
      frame = requestAnimationFrame(tick)
    }
    let frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [anchorRef, measure])

  useEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    // content growth re-measures (late fonts, images)
    const observer = new ResizeObserver(measure)
    observer.observe(menu)
    return () => observer.disconnect()
  }, [measure])

  // latest onClose, so the document listeners below never resubscribe
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  })

  const isMenu = role === 'menu'

  // A keyboard-opened menu takes the caret: the marked current item when one
  // exists, else the first enabled one. Current is the checked radio or
  // checkbox, else the plain item marked aria-current. Runs once placed (a
  // hidden layer cannot take focus), skips when content already focused itself
  // -- the model filter's autofocus keeps its caret -- and pointer opens never
  // steal.
  useLayoutEffect(() => {
    if (!isMenu || placement === null || !lastInputWasKeyboard) return
    const menu = menuRef.current
    if (menu === null || menu.contains(document.activeElement)) return
    const items = enabledItems(menu)
    const current = items.find(
      (el) =>
        el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-current') === 'true',
    )
    ;(current ?? items[0])?.focus({ preventScroll: true })
  }, [isMenu, placement])

  useEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    overlayEnter(menu)
    const onKey = (ev: KeyboardEvent) => {
      // only the topmost layer answers, and never a press claimed elsewhere
      if (!overlayTopmost(menu) || ev.defaultPrevented) return
      if (ev.isComposing) return // an IME mid-composition keeps its keys
      // chords like Ctrl+Escape belong to the platform, never to a layer
      const plain = !ev.ctrlKey && !ev.metaKey && !ev.altKey
      if (plain && ev.key === 'Escape') {
        closeRef.current()
        return
      }
      if (!isMenu || !plain) return
      onMenuKey(ev, menu, anchorRef.current, () => closeRef.current())
    }
    const onPointerDown = (ev: PointerEvent) => {
      // a claimed press is never an outside dismissal, matching the keyboard path
      if (ev.defaultPrevented) return
      const target = ev.target as Node
      // the trigger toggles itself, inside the menu is this component's ground
      if (menuRef.current?.contains(target) || anchorRef.current?.contains(target)) return
      closeRef.current()
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      // leave the stack before restoring focus, so a popover still open
      // beneath never sees its own Escape swallowed by this close
      overlayLeave(menu)
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onPointerDown)
      if (restoreTarget !== null && restoreTarget.isConnected) restoreTarget.focus()
    }
  }, [anchorRef, isMenu, restoreTarget])

  // hidden until the first measure, so an unplaced layer never flashes at (0,0)
  // the viewport width custom property lets the stylesheet's minimum yield
  // to the same cap maxWidth carries
  const layerStyle: CSSProperties & { '--menu-viewport-width'?: string } = {
    ...style,
    position: 'fixed',
    visibility: placement ? undefined : 'hidden',
    left: placement?.left,
    top: placement?.top,
    // max-content keeps a content-sized layer off the shrink-to-fit track
    // its left placement feeds, the cap above bounds it instead
    width: placement?.width ?? 'max-content',
    minWidth: placement?.minWidth,
    maxWidth: placement?.maxWidth,
    maxHeight: placement?.maxHeight,
    '--menu-viewport-width': placement ? `${placement.maxWidth}px` : undefined,
    // the cap binds only below the CSS one, so the scrolling it needs
    // travels with it for layers whose stylesheet overflow stays visible
    overflowY: placement?.maxHeight !== undefined ? 'auto' : undefined,
  }
  return createPortal(
    <div
      ref={menuRef}
      className={className === undefined ? 'pop-fade' : `pop-fade ${className}`}
      style={layerStyle}
    >
      {header}
      {/* the rest of the caller's attributes name and describe the role,
          so they ride the same element as it */}
      <div role={role} {...rest} className="menu-body">
        {children}
      </div>
    </div>,
    document.body,
  )
}

// onMenuKey drives a role=menu layer's roving focus: arrows walk the enabled
// items with wrap-around, Home and End jump to the ends, and a Tab whose walk
// would strand focus behind the visible menu closes it. Presses in editable
// content keep their native meaning, and strangers' carets are left alone --
// only items, the trigger and the layer's own filter answer.
function onMenuKey(
  ev: KeyboardEvent,
  menu: HTMLElement,
  anchor: HTMLElement | null,
  close: () => void,
): void {
  const target = ev.target
  const editable =
    target instanceof HTMLElement &&
    (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
  if (ev.key === 'Tab') {
    if (editable) {
      // a stranger's caret keeps its native walk
      if (!menu.contains(target)) return
      // the layer's filter walks onto enabled results natively. A miss, or
      // the backward walk, would strand outside the open menu, so it dismisses
      if (!ev.shiftKey && enabledItems(menu).length > 0) return
    }
    // closing restores the opener, then the walk continues from there
    close()
    return
  }
  // other presses in a text field keep their native meaning: the model
  // menu's filter drives results, not item focus
  if (editable) return
  const active = document.activeElement
  const items = enabledItems(menu)
  let at = items.indexOf(active as HTMLElement)
  if (at < 0 && active !== anchor) return // a caret elsewhere keeps its keys
  switch (ev.key) {
    case 'ArrowDown':
      ev.preventDefault() // page scroll never escapes the menu
      at = at < 0 ? 0 : (at + 1) % items.length
      break
    case 'ArrowUp':
      ev.preventDefault()
      at = at < 0 ? items.length - 1 : (at - 1 + items.length) % items.length
      break
    case 'Home':
      ev.preventDefault()
      at = 0
      break
    case 'End':
      ev.preventDefault()
      at = items.length - 1
      break
    default:
      return // Enter and Space activate the focused native item themselves
  }
  items[at]?.focus()
}
