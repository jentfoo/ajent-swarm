import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useRafThrottled } from './useRafThrottled'

// The hook under a clock-driven frame stub: requestAnimationFrame rides a 16ms
// fake timer, so advanceTimersByTime stands in for a paint and deltas can land
// between frame boundaries the way live streaming does. A queue flushed by
// hand cannot see the starvation, where every value change canceled the pending
// frame before a real frame boundary ever ran it.

const frameMs = 16
let framesFired = 0

beforeEach(() => {
  vi.useFakeTimers()
  framesFired = 0
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    return setTimeout(() => {
      framesFired += 1
      cb(0)
    }, frameMs) as unknown as number
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('useRafThrottled', () => {
  it('commits during a sustained stream', () => {
    // deltas every 5ms always land inside the pending frame's window, the
    // cadence that used to cancel every commit until the stream paused
    const { result, rerender } = renderHook(({ v }) => useRafThrottled(v), {
      initialProps: { v: 0 },
    })

    for (let i = 1; i <= 12; i++) {
      rerender({ v: i })
      act(() => vi.advanceTimersByTime(5))
    }

    expect(result.current).toBe(12)
    expect(framesFired).toBeLessThan(12) // the frame rate stays bounded
  })

  it('commits once per frame with the latest value', () => {
    const { result, rerender } = renderHook(({ v }) => useRafThrottled(v), {
      initialProps: { v: 'v1' },
    })

    rerender({ v: 'v2' })
    rerender({ v: 'v3' }) // both inside one frame window
    expect(result.current).toBe('v1') // nothing commits mid-window
    act(() => vi.advanceTimersByTime(frameMs))
    expect(result.current).toBe('v3')

    rerender({ v: 'v4' }) // the next window schedules its own commit
    expect(result.current).toBe('v3')
    act(() => vi.advanceTimersByTime(frameMs))
    expect(result.current).toBe('v4')
  })

  it('commits when updates pause', () => {
    const { result, rerender } = renderHook(({ v }) => useRafThrottled(v), {
      initialProps: { v: 'v1' },
    })

    rerender({ v: 'v2' })
    act(() => vi.advanceTimersByTime(frameMs))
    expect(result.current).toBe('v2')

    rerender({ v: 'v3' })
    act(() => vi.advanceTimersByTime(frameMs))
    expect(result.current).toBe('v3')
  })

  it('cancels the pending frame on unmount', () => {
    const { rerender, unmount } = renderHook(({ v }) => useRafThrottled(v), {
      initialProps: { v: 'v1' },
    })

    rerender({ v: 'v2' }) // a commit is pending when the consumer unmounts
    unmount()
    act(() => vi.advanceTimersByTime(frameMs * 3))

    expect(framesFired).toBe(0)
  })
})
