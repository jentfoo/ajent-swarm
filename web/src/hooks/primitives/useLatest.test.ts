import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { useLatest } from './useLatest'

describe('useLatest', () => {
  it('starts at the first value', () => {
    const { result } = renderHook(() => useLatest(1))
    expect(result.current.current).toBe(1)
  })

  it('mirrors re-renders after commit', () => {
    const { result, rerender } = renderHook(({ v }) => useLatest(v), { initialProps: { v: 1 } })
    rerender({ v: 2 })
    expect(result.current.current).toBe(2)
  })
})
