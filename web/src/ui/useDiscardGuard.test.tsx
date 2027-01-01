import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { useDiscardGuard } from './useDiscardGuard'

describe('useDiscardGuard', () => {
  it('closes straight through while clean', () => {
    const onClose = vi.fn()
    const { result } = renderHook(() => useDiscardGuard(onClose, false))
    act(() => result.current.requestClose())
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(result.current.confirming).toBe(false)
  })

  it('asks first while dirty', () => {
    const onClose = vi.fn()
    const { result } = renderHook(() => useDiscardGuard(onClose, true))
    act(() => result.current.requestClose())
    expect(onClose).not.toHaveBeenCalled()
    expect(result.current.confirming).toBe(true)
    // keeping editing leaves the layer guarded
    act(() => result.current.keepEditing())
    expect(result.current.confirming).toBe(false)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('settles the confirm into the close', () => {
    const onClose = vi.fn()
    const { result } = renderHook(() => useDiscardGuard(onClose, true))
    act(() => result.current.requestClose())
    act(() => result.current.discard())
    expect(result.current.confirming).toBe(false)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('mounts no shield for an undefined dirty', () => {
    const { result } = renderHook(() => useDiscardGuard(() => {}, undefined))
    expect(result.current.historyShield).toBeNull()
  })

  it('mounts the shield for a clean dialog when alwaysBack holds', () => {
    const { result } = renderHook(() => useDiscardGuard(() => {}, false, { alwaysBack: true }))
    expect(result.current.historyShield).not.toBeNull()
  })
})
