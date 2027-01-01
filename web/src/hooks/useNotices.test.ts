import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useNotices } from './useNotices'
import type { AttentionItem } from '../state/attention'

// useNotices under frozen timers: the dwell boundary arms one timer, the
// notices list re-reads when that boundary passes even with no digest change.

function item(sessionId: string, since: number): AttentionItem {
  return {
    sessionId,
    kind: 'needs-input',
    reason: 'allow write?',
    since,
    pid: 1,
    running: false,
    parked: false,
  }
}

describe('useNotices', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('holds a young dialog until the boundary', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    const { result } = renderHook(() => useNotices([item('young', 6_000)]))

    expect(result.current).toEqual([])
    act(() => vi.advanceTimersByTime(1_500))
    expect(result.current.map((i) => i.sessionId)).toEqual(['young'])
  })

  it('releases two waiting items in boundary order', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    const { result } = renderHook(() => useNotices([item('late', 7_000), item('early', 6_000)]))

    expect(result.current).toEqual([])
    act(() => vi.advanceTimersByTime(1_500))
    expect(result.current.map((i) => i.sessionId)).toEqual(['early'])
    act(() => vi.advanceTimersByTime(1_000))
    expect(result.current.map((i) => i.sessionId)).toEqual(['late', 'early'])
  })
})
