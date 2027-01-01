import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TileDivider } from './TileDivider'

// jsdom's frame clock runs on real time, so divider batches are queued and
// flushed by hand: one flush stands in for one paint.
const rafCallbacks = new Map<number, FrameRequestCallback>()
let rafSeq = 0
const realRaf = window.requestAnimationFrame
const realCancelRaf = window.cancelAnimationFrame

function flushFrame() {
  const cbs = [...rafCallbacks.values()]
  rafCallbacks.clear()
  act(() => {
    cbs.forEach((cb) => cb(0))
  })
}

describe('TileDivider', () => {
  beforeEach(() => {
    // jsdom ships no pointer capture, divider drags only need the events
    Element.prototype.setPointerCapture = () => {}
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      rafSeq += 1
      rafCallbacks.set(rafSeq, cb)
      return rafSeq
    }
    window.cancelAnimationFrame = (id: number) => {
      rafCallbacks.delete(id)
    }
  })

  afterEach(() => {
    Reflect.deleteProperty(Element.prototype, 'setPointerCapture')
    window.requestAnimationFrame = realRaf
    window.cancelAnimationFrame = realCancelRaf
    rafCallbacks.clear()
  })

  // mountDivider renders the divider inside a 1000x600 box so a drag's
  // clientX/clientY maps to a clean ratio.
  function mountDivider(dir: 'row' | 'column', onResize: (splitId: string, ratio: number) => void) {
    render(
      <div style={{ width: 1000, height: 600 }} data-testid="box">
        <TileDivider dir={dir} splitId="s1" onResize={onResize} />
      </div>,
    )
    const box = screen.getByTestId('box')
    vi.spyOn(box, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 600))
    return screen.getByRole('separator')
  }

  it('renders a separator oriented to its split', () => {
    render(<TileDivider dir="row" splitId="s1" onResize={() => {}} />)
    const sep = screen.getByRole('separator')
    expect(sep.getAttribute('aria-orientation')).toBe('vertical')
    expect(sep.className).toContain('v')
  })

  it('commits the dragged ratio once per frame', () => {
    const ratios: number[] = []
    const divider = mountDivider('row', (_id, ratio) => ratios.push(ratio))
    fireEvent.pointerDown(divider, { pointerId: 1, isPrimary: true, clientX: 250, clientY: 0 })
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 500, clientY: 0 })
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 750, clientY: 0 })
    flushFrame()
    expect(ratios).toEqual([0.75])
  })

  it('lands the final ratio on release without a frame', () => {
    const ratios: number[] = []
    const divider = mountDivider('row', (_id, ratio) => ratios.push(ratio))
    fireEvent.pointerDown(divider, { pointerId: 1, isPrimary: true, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 400, clientY: 0 })
    fireEvent.pointerUp(divider, { pointerId: 1 })
    expect(ratios).toEqual([0.4])
    flushFrame() // no pending frame survives the release
    expect(ratios).toEqual([0.4])
  })

  it('ignores a second pointer and foreign moves', () => {
    const ratios: number[] = []
    const divider = mountDivider('column', (_id, ratio) => ratios.push(ratio))
    const captured: number[] = []
    vi.spyOn(divider, 'setPointerCapture').mockImplementation((id: number) => {
      captured.push(id)
    })
    fireEvent.pointerDown(divider, { pointerId: 1, isPrimary: true, clientX: 0, clientY: 300 })
    // a second contact never adopts the gesture, the capture stays with the
    // pointer that started the drag
    fireEvent.pointerDown(divider, { pointerId: 2, isPrimary: true, clientX: 0, clientY: 0 })
    expect(captured).toEqual([1])
    fireEvent.pointerMove(divider, { pointerId: 2, clientY: 600 })
    fireEvent.pointerMove(divider, { pointerId: 1, clientY: 450 })
    flushFrame()
    expect(ratios).toEqual([0.75])
  })

  it('stops resizing when the drag is cancelled mid-gesture', () => {
    const ratios: number[] = []
    const divider = mountDivider('row', (_id, ratio) => ratios.push(ratio))
    fireEvent.pointerDown(divider, { pointerId: 1, isPrimary: true, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 800, clientY: 0 })
    flushFrame()
    // the system takes the pointer back: the drag ends where it last applied
    fireEvent.pointerCancel(divider, { pointerId: 1 })

    // movement with no drag live must not keep resizing the split
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 100, clientY: 0 })
    flushFrame()
    expect(ratios).toEqual([0.8])
  })

  it('ends the drag when the divider loses pointer capture', () => {
    const ratios: number[] = []
    const divider = mountDivider('row', (_id, ratio) => ratios.push(ratio))
    fireEvent.pointerDown(divider, { pointerId: 1, isPrimary: true, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 800, clientY: 0 })
    // capture stolen or dropped mid-gesture is an ending like any other: the
    // pending move lands, then nothing feeds the split anymore
    fireEvent(divider, new PointerEvent('lostpointercapture', { pointerId: 1, bubbles: true }))
    expect(ratios).toEqual([0.8])
    flushFrame() // no pending frame survives the lost capture
    expect(ratios).toEqual([0.8])

    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 100, clientY: 0 })
    flushFrame()
    expect(ratios).toEqual([0.8])
  })

  it('a non-primary contact never starts a resize', () => {
    const ratios: number[] = []
    const divider = mountDivider('row', (_id, ratio) => ratios.push(ratio))
    const capture = vi.spyOn(divider, 'setPointerCapture')

    // a second finger's contact (another touch held elsewhere) starts nothing
    fireEvent.pointerDown(divider, { pointerId: 2, isPrimary: false, clientX: 800, clientY: 0 })
    expect(capture).not.toHaveBeenCalled()
    fireEvent.pointerMove(divider, { pointerId: 2, clientX: 800, clientY: 0 })
    flushFrame()
    fireEvent.pointerUp(divider, { pointerId: 2, clientX: 800, clientY: 0 })
    expect(ratios).toEqual([])
  })
})
