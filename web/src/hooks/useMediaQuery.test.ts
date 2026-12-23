import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { mobileLayout, useMediaQuery } from './useMediaQuery'

// mediaStub installs a matchMedia double over a mutable per-query table: set
// flips a query's match and fires the listeners useMediaQuery subscribes
// through. matches stays a live getter, the way a real MediaQueryList reports.
function mediaStub(initial: Record<string, boolean>) {
  const matches = new Map(Object.entries(initial))
  const listeners = new Map<string, Set<() => void>>()
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return matches.get(query) ?? false
    },
    media: query,
    onchange: null,
    addEventListener: (_type: string, cb: () => void) => {
      const subs = listeners.get(query) ?? new Set<() => void>()
      subs.add(cb)
      listeners.set(query, subs)
    },
    removeEventListener: (_type: string, cb: () => void) => {
      listeners.get(query)?.delete(cb)
    },
  }))
  return {
    set(query: string, next: boolean) {
      matches.set(query, next)
      listeners.get(query)?.forEach((cb) => cb())
    },
    listenerCount(query: string) {
      return listeners.get(query)?.size ?? 0
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useMediaQuery', () => {
  it.each([
    ['matching', true],
    ['unmatching', false],
  ])('reports the %s initial match', (_name, matches) => {
    mediaStub({ '(pointer: coarse)': matches })

    const { result } = renderHook(() => useMediaQuery('(pointer: coarse)'))

    expect(result.current).toBe(matches)
  })

  it('follows change events', () => {
    const media = mediaStub({ [mobileLayout]: false })
    const { result } = renderHook(() => useMediaQuery(mobileLayout))
    expect(result.current).toBe(false)

    act(() => media.set(mobileLayout, true))
    expect(result.current).toBe(true)

    act(() => media.set(mobileLayout, false))
    expect(result.current).toBe(false)
  })

  it('resynchronizes when the query changes', () => {
    mediaStub({ '(pointer: coarse)': true, [mobileLayout]: false })
    const { result, rerender } = renderHook(useMediaQuery, { initialProps: '(pointer: coarse)' })
    expect(result.current).toBe(true)

    // the new query's live match, not the previous query's value
    rerender(mobileLayout)
    expect(result.current).toBe(false)

    rerender('(pointer: coarse)')
    expect(result.current).toBe(true)
  })

  it('drops the retired query listener', () => {
    const media = mediaStub({ '(pointer: coarse)': false, [mobileLayout]: false })
    const { result, rerender } = renderHook(useMediaQuery, { initialProps: mobileLayout })
    expect(media.listenerCount(mobileLayout)).toBe(1)

    rerender('(pointer: coarse)')
    expect(result.current).toBe(false)
    // the retired query stands down, the active query owns the one subscription
    expect(media.listenerCount(mobileLayout)).toBe(0)
    expect(media.listenerCount('(pointer: coarse)')).toBe(1)
  })
})
