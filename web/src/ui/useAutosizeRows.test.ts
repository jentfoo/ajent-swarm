import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { useAutosizeRows } from './useAutosizeRows'

describe('useAutosizeRows', () => {
  it('sizes the field to its content and reports uncapped', () => {
    const area = document.createElement('textarea')
    document.body.appendChild(area)
    Object.defineProperty(area, 'scrollHeight', { value: 48, configurable: true })
    const ref = { current: area }
    const { result } = renderHook(() => useAutosizeRows(ref, true, 'one line'))
    expect(result.current.capped).toBe(false)
    // the height follows the content's line boxes
    expect(Number.parseFloat(area.style.height)).toBeGreaterThan(0)
    area.remove()
  })

  it('caps the field at the viewport share', () => {
    const area = document.createElement('textarea')
    document.body.appendChild(area)
    Object.defineProperty(area, 'scrollHeight', { value: 5000, configurable: true })
    const ref = { current: area }
    const { result } = renderHook(() => useAutosizeRows(ref, true, 'many\nlines'))
    expect(result.current.capped).toBe(true)
    const height = Number.parseFloat(area.style.height)
    // the cap sits between minRows and maxRows line boxes at fallbackRowPx
    expect(height).toBeLessThanOrEqual(12 * 24)
    area.remove()
  })

  it('leaves the field alone when autosize stands down', () => {
    const area = document.createElement('textarea')
    document.body.appendChild(area)
    const ref = { current: area }
    renderHook(() => useAutosizeRows(ref, false, 'text'))
    expect(area.style.height).toBe('')
    area.remove()
  })

  it('re-measures on resize', () => {
    const area = document.createElement('textarea')
    document.body.appendChild(area)
    const ref = { current: area }
    renderHook(() => useAutosizeRows(ref, true, 'text'))
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })
    expect(area.style.height).not.toBe('')
    area.remove()
  })
})
