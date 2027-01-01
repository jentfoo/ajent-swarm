import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { useStableValue } from './useStableValue'

describe('useStableValue', () => {
  it('keeps identity while same holds', () => {
    const { result, rerender } = renderHook(({ v }) => useStableValue(v, () => true), {
      initialProps: { v: { n: 1 } },
    })
    const first = result.current
    rerender({ v: { n: 1 } })
    expect(result.current).toBe(first)
  })

  it('commits and returns the next value when same breaks', () => {
    const { result, rerender } = renderHook(({ v }) => useStableValue(v, (a, b) => a.n === b.n), {
      initialProps: { v: { n: 1 } },
    })
    rerender({ v: { n: 2 } })
    expect(result.current).toEqual({ n: 2 })
    // the commit sticks across renders without calling same true again
    rerender({ v: { n: 2 } })
    expect(result.current).toEqual({ n: 2 })
  })
})
