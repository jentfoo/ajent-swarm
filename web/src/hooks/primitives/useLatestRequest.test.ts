import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { useLatestRequest } from './useLatestRequest'

// The newest read owns the slot: a fresh run aborts its predecessor and a
// superseded reply commits nothing, even when the loser ignores the signal.

describe('useLatestRequest', () => {
  it('passes a fresh signal to each run', async () => {
    const { result } = renderHook(() => useLatestRequest())
    let first: AbortSignal | undefined
    await act(async () => {
      await result.current.run((signal) => {
        first = signal
        return Promise.resolve(signal)
      })
    })
    const second = await act(async () => result.current.run((signal) => Promise.resolve(signal)))
    expect(second).toBeInstanceOf(AbortSignal)
    expect(second).not.toBe(first)
  })

  it('aborts the predecessor when a new run starts', async () => {
    const { result } = renderHook(() => useLatestRequest())
    let firstSignal: AbortSignal | undefined
    await act(async () => {
      void result.current.run((signal) => {
        firstSignal = signal
        return new Promise<never>(() => {})
      })
      await result.current.run(() => Promise.resolve('second'))
    })
    expect(firstSignal?.aborted).toBe(true)
  })

  it('resolves a superseded winner to null', async () => {
    const { result } = renderHook(() => useLatestRequest())
    let first: Promise<string | null> | undefined
    await act(async () => {
      first = result.current.run(
        () => new Promise<string>((res) => setTimeout(() => res('late'), 5)),
      )
      await result.current.run(() => Promise.resolve('new'))
    })
    expect(await first).toBeNull()
  })

  it('propagates errors from the current run', async () => {
    const { result } = renderHook(() => useLatestRequest())
    await act(async () => {
      await expect(result.current.run(() => Promise.reject(new Error('boom')))).rejects.toThrow(
        'boom',
      )
    })
  })

  it('retires the in-flight run on invalidate', async () => {
    const { result } = renderHook(() => useLatestRequest())
    let signal: AbortSignal | undefined
    let late: Promise<string | null> | undefined
    await act(async () => {
      late = result.current.run((s) => {
        signal = s
        return new Promise<string>((res) => setTimeout(() => res('late'), 5))
      })
      result.current.invalidate()
    })
    expect(signal?.aborted).toBe(true)
    expect(await late).toBeNull()
  })

  it('invalidates on unmount', async () => {
    const { result, unmount } = renderHook(() => useLatestRequest())
    let signal: AbortSignal | undefined
    let late: Promise<string | null> | undefined
    await act(async () => {
      late = result.current.run((s) => {
        signal = s
        return new Promise<string>((res) => setTimeout(() => res('late'), 5))
      })
    })
    unmount()
    expect(signal?.aborted).toBe(true)
    await act(async () => {})
    expect(await late).toBeNull()
  })
})
