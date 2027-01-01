import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { useGlobalKey } from './useGlobalKey'

// The window-level guard chain, dispatched at directly.

function press(init: Partial<KeyboardEventInit> = {}): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { key: 'k', cancelable: true, ...init })
  window.dispatchEvent(ev)
  return ev
}

describe('useGlobalKey', () => {
  it('fires on a match and claims the press', () => {
    const onFire = vi.fn()
    renderHook(() => useGlobalKey({ match: (ev) => ev.key === 'k', onFire }))
    const ev = press()
    expect(onFire).toHaveBeenCalledOnce()
    expect(ev.defaultPrevented).toBe(true)
  })

  it('skips non-matches without claiming', () => {
    const onFire = vi.fn()
    renderHook(() => useGlobalKey({ match: (ev) => ev.key === 'x', onFire }))
    const ev = press()
    expect(onFire).not.toHaveBeenCalled()
    expect(ev.defaultPrevented).toBe(false)
  })

  it('fires without claiming when claim is false', () => {
    const onFire = vi.fn()
    renderHook(() => useGlobalKey({ match: () => true, onFire, claim: false }))
    const ev = press()
    expect(onFire).toHaveBeenCalledOnce()
    expect(ev.defaultPrevented).toBe(false)
  })

  it('stands down while disabled', () => {
    const onFire = vi.fn()
    renderHook(() => useGlobalKey({ match: () => true, onFire, enabled: false }))
    press()
    expect(onFire).not.toHaveBeenCalled()
  })

  it('stands down for editable targets', () => {
    const onFire = vi.fn()
    renderHook(() => useGlobalKey({ match: () => true, onFire }))
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    // the event bubbles from the target, so one dispatch reaches the window
    const ev = new KeyboardEvent('keydown', { key: 'k', cancelable: true, bubbles: true })
    input.dispatchEvent(ev)
    expect(onFire).not.toHaveBeenCalled()
    input.remove()
  })

  it('fires on editable targets when ignoreEditable is set', () => {
    const onFire = vi.fn()
    renderHook(() => useGlobalKey({ match: () => true, onFire, ignoreEditable: true }))
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    const ev = new KeyboardEvent('keydown', { key: 'k', cancelable: true, bubbles: true })
    input.dispatchEvent(ev)
    expect(onFire).toHaveBeenCalledOnce()
    input.remove()
  })

  it('gates through when', () => {
    const onFire = vi.fn()
    renderHook(() => useGlobalKey({ match: () => true, onFire, when: () => false }))
    press()
    expect(onFire).not.toHaveBeenCalled()
  })

  it('reads the latest options without resubscribing', () => {
    const onFire = vi.fn()
    const { rerender } = renderHook(
      ({ fire }: { fire: () => void }) => useGlobalKey({ match: () => true, onFire: fire }),
      { initialProps: { fire: onFire } },
    )
    const second = vi.fn()
    rerender({ fire: second })
    press()
    expect(second).toHaveBeenCalledOnce()
    expect(onFire).not.toHaveBeenCalled()
  })
})
