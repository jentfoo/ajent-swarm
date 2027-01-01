import { fireEvent, render } from '@testing-library/react'
import { useEffect, useRef } from 'react'
import type { ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { useOverlayDismiss } from './overlayStack'
import { usePullDown } from './usePullDown'

// The shared pull gesture against a real ancestor scroller: the threshold fire
// crosses mid-move and retires, the release fire lifts past the threshold, and
// scrolled starts, extra fingers and the disabled state stay silent.

function Harness({
  onPull,
  fire,
  enabled = true,
  layered = false,
}: {
  onPull: () => void
  fire: 'threshold' | 'release'
  enabled?: boolean
  layered?: boolean
}): ReactElement {
  const surface = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  usePullDown(surface, { threshold: 64, fire, enabled, onPull })

  // jsdom lays nothing out, report real overflow so resolution lands on the
  // page scroller
  useEffect(() => {
    const el = scroller.current!
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 800 })
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 200 })
  }, [])

  return (
    <>
      <div ref={scroller} data-testid="scroller" style={{ overflowY: 'auto' }}>
        <div ref={surface} data-testid="surface">
          <span data-testid="row">row</span>
        </div>
      </div>
      {layered && <Layer />}
    </>
  )
}

// Layer mounts one registered overlay element, the seam ModalShell and the
// mobile sheets share through useOverlayDismiss, so overlayOpen() reads true
// for exactly as long as it stays mounted.
function Layer(): ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  useOverlayDismiss(ref, () => {})
  return <div ref={ref} data-testid="layer" />
}

// pullGesture rides one finger down and lifts it again
function pullGesture(el: HTMLElement, fromY: number, toY: number, id = 0) {
  fireEvent.touchStart(el, { touches: [{ identifier: id, clientY: fromY }] })
  if (toY !== fromY) fireEvent.touchMove(el, { touches: [{ identifier: id, clientY: toY }] })
  fireEvent.touchEnd(el, { touches: [], changedTouches: [{ identifier: id, clientY: toY }] })
}

describe('usePullDown threshold fire', () => {
  it('fires once when the move crosses the threshold', () => {
    const onPull = vi.fn()
    const surface = render(<Harness onPull={onPull} fire="threshold" />).getByTestId('surface')

    fireEvent.touchStart(surface, { touches: [{ identifier: 0, clientY: 200 }] })
    fireEvent.touchMove(surface, { touches: [{ identifier: 0, clientY: 240 }] })
    expect(onPull).not.toHaveBeenCalled()
    fireEvent.touchMove(surface, { touches: [{ identifier: 0, clientY: 270 }] })
    expect(onPull).toHaveBeenCalledOnce()
    // retired until the next touchstart
    fireEvent.touchMove(surface, { touches: [{ identifier: 0, clientY: 400 }] })
    expect(onPull).toHaveBeenCalledOnce()
  })

  it('re-arms on the next touchstart', () => {
    const onPull = vi.fn()
    const surface = render(<Harness onPull={onPull} fire="threshold" />).getByTestId('surface')

    pullGesture(surface, 200, 300)
    expect(onPull).toHaveBeenCalledOnce()
    pullGesture(surface, 200, 300)
    expect(onPull).toHaveBeenCalledTimes(2)
  })

  it('voids a touch that scrolled first', () => {
    const onPull = vi.fn()
    const { getByTestId } = render(<Harness onPull={onPull} fire="threshold" />)
    const surface = getByTestId('surface')
    const scroller = getByTestId('scroller')

    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 40 })
    fireEvent.touchStart(surface, { touches: [{ identifier: 0, clientY: 200 }] })
    fireEvent.touchMove(surface, { touches: [{ identifier: 0, clientY: 400 }] })
    expect(onPull).not.toHaveBeenCalled()
  })
  it('voids on a second finger', () => {
    const onPull = vi.fn()
    const surface = render(<Harness onPull={onPull} fire="threshold" />).getByTestId('surface')

    fireEvent.touchStart(surface, { touches: [{ identifier: 0, clientY: 200 }] })
    fireEvent.touchStart(surface, { touches: [{ identifier: 1, clientY: 210 }] })
    fireEvent.touchMove(surface, { touches: [{ identifier: 0, clientY: 400 }] })
    expect(onPull).not.toHaveBeenCalled()
  })
})

describe('usePullDown release fire', () => {
  it('fires when the seeded finger lifts past the threshold', () => {
    const onPull = vi.fn()
    const surface = render(<Harness onPull={onPull} fire="release" />).getByTestId('surface')

    pullGesture(surface, 200, 280)
    expect(onPull).toHaveBeenCalledOnce()
  })

  it('never fires below the threshold', () => {
    const onPull = vi.fn()
    const surface = render(<Harness onPull={onPull} fire="release" />).getByTestId('surface')

    pullGesture(surface, 200, 240)
    expect(onPull).not.toHaveBeenCalled()
  })

  it('stands down while disabled', () => {
    const onPull = vi.fn()
    const { getByTestId, rerender } = render(
      <Harness onPull={onPull} fire="release" enabled={false} />,
    )
    const surface = getByTestId('surface')
    pullGesture(surface, 200, 280)
    expect(onPull).not.toHaveBeenCalled()

    rerender(<Harness onPull={onPull} fire="release" enabled />)
    pullGesture(surface, 200, 280)
    expect(onPull).toHaveBeenCalledOnce()
  })

  it('stands down behind an open layer', () => {
    const onPull = vi.fn()
    const surface = render(<Harness onPull={onPull} fire="release" layered />).getByTestId(
      'surface',
    )

    // the open layer owns the page: even a full drag down at rest never seeds
    pullGesture(surface, 200, 280)
    expect(onPull).not.toHaveBeenCalled()
  })
})
