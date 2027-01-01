import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { useInFlight } from './useInFlight'

describe('useInFlight', () => {
  it('resolves the value and clears busy after the call settles', async () => {
    const { result } = renderHook(() => useInFlight())
    await act(async () => {
      const out = await result.current.run(async () => 'done')
      expect(out).toBe('done')
    })
    expect(result.current.busy).toBe(false)
  })

  it('clears busy after a rejection', async () => {
    const { result } = renderHook(() => useInFlight())
    await act(async () => {
      await expect(result.current.run(() => Promise.reject(new Error('no')))).rejects.toThrow('no')
    })
    expect(result.current.busy).toBe(false)
  })

  it('drops overlapping calls', async () => {
    const { result } = renderHook(() => useInFlight())
    await act(async () => {
      const first = result.current.run(async () => 'first')
      const second = await result.current.run(async () => 'second')
      expect(second).toBeUndefined()
      await first
    })
  })

  it('gates the manual form through enter and leave', () => {
    const { result } = renderHook(() => useInFlight())
    expect(result.current.busy).toBe(false)
    act(() => {
      expect(result.current.enter()).toBe(true)
    })
    expect(result.current.busy).toBe(true)
    act(() => {
      expect(result.current.enter()).toBe(false)
      result.current.leave()
    })
    expect(result.current.busy).toBe(false)
    act(() => {
      expect(result.current.enter()).toBe(true)
    })
  })
})
