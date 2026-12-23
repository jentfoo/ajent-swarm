import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { usePoll } from './usePoll'

// usePoll under frozen timers: the fn spy counts every call so tests can tell
// the mount tick, interval beats and visibility refreshes apart. pinVisibility
// overwrites document.visibilityState, jsdom keeps the real getter on the
// prototype so the afterEach delete restores it. flipVisibility reports a
// real transition, the change event a browser dispatches with it.
function pinVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  })
}

function flipVisibility(state: 'visible' | 'hidden') {
  pinVisibility(state)
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('usePoll', () => {
  afterEach(() => {
    Reflect.deleteProperty(document, 'visibilityState')
    vi.useRealTimers()
  })

  it('ticks_on_mount_then_interval', () => {
    vi.useFakeTimers()
    const fn = vi.fn()
    renderHook(() => usePoll(fn, 1_000))

    expect(fn).toHaveBeenCalledTimes(1)
    act(() => vi.advanceTimersByTime(1_000))
    expect(fn).toHaveBeenCalledTimes(2)
    act(() => vi.advanceTimersByTime(1_000))
    expect(fn).toHaveBeenCalledTimes(3)
  })

  it('skips_hidden_beats', () => {
    vi.useFakeTimers()
    const fn = vi.fn()
    renderHook(() => usePoll(fn, 1_000))

    act(() => flipVisibility('hidden'))
    expect(fn).toHaveBeenCalledTimes(1) // only the visible mount tick
    act(() => vi.advanceTimersByTime(10_000))
    expect(fn).toHaveBeenCalledTimes(1)

    act(() => flipVisibility('visible'))
    expect(fn).toHaveBeenCalledTimes(2) // a regained tab refreshes now
  })

  it('keeps_slower_cadence_hidden', () => {
    vi.useFakeTimers()
    const fn = vi.fn()
    renderHook(() => usePoll(fn, 1_000, 30_000))

    act(() => flipVisibility('hidden'))
    expect(fn).toHaveBeenCalledTimes(1)
    act(() => vi.advanceTimersByTime(1_000))
    expect(fn).toHaveBeenCalledTimes(1) // the foreground beat is gone
    act(() => vi.advanceTimersByTime(29_000))
    expect(fn).toHaveBeenCalledTimes(2) // the background beat lands
  })

  it('mounts_hidden_on_background_cadence', () => {
    vi.useFakeTimers()
    pinVisibility('hidden') // a hidden load never saw a change event
    const fn = vi.fn()
    renderHook(() => usePoll(fn, 1_000, 30_000))

    expect(fn).toHaveBeenCalledTimes(1) // the background cadence opens
    act(() => vi.advanceTimersByTime(1_000))
    expect(fn).toHaveBeenCalledTimes(1) // no foreground speed while hidden
    act(() => vi.advanceTimersByTime(29_000))
    expect(fn).toHaveBeenCalledTimes(2)

    act(() => flipVisibility('visible'))
    expect(fn).toHaveBeenCalledTimes(3) // visible again refreshes and speeds up
    act(() => vi.advanceTimersByTime(1_000))
    expect(fn).toHaveBeenCalledTimes(4)
  })

  it('mounts_hidden_silent_until_visible', () => {
    vi.useFakeTimers()
    pinVisibility('hidden')
    const fn = vi.fn()
    renderHook(() => usePoll(fn, 1_000))

    act(() => vi.advanceTimersByTime(60_000))
    expect(fn).not.toHaveBeenCalled()

    act(() => flipVisibility('visible'))
    expect(fn).toHaveBeenCalledTimes(1)
    act(() => vi.advanceTimersByTime(1_000))
    expect(fn).toHaveBeenCalledTimes(2)
  })
})
