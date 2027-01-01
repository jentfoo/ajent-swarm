import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { useRovingCursor } from './useRovingCursor'

const keys = ['a', 'b', 'c']

describe('useRovingCursor', () => {
  it('rests on the selected row until moved', () => {
    const { result } = renderHook(() => useRovingCursor(keys, 'b'))
    expect(result.current.cursorKey).toBeNull()
    expect(result.current.cursor).toBe('b')
    expect(result.current.cursorIndex).toBe(1)
  })

  it('follows reality when the resting row vanishes', () => {
    const { result, rerender } = renderHook(
      ({ rowKeys, selected }: { rowKeys: string[]; selected: string | null }) =>
        useRovingCursor(rowKeys, selected),
      { initialProps: { rowKeys: keys, selected: 'c' as string | null } },
    )
    expect(result.current.cursor).toBe('c')
    // the row no longer listed snaps the cursor to the first one
    rerender({ rowKeys: ['a'], selected: 'c' })
    expect(result.current.cursor).toBe('a')
    expect(result.current.cursorIndex).toBe(0)
  })

  it('keeps the selection while snapping', () => {
    const { result, rerender } = renderHook(
      ({ rowKeys }: { rowKeys: string[] }) => useRovingCursor(rowKeys, 'c'),
      { initialProps: { rowKeys: keys } },
    )
    rerender({ rowKeys: ['a'] })
    expect(result.current.cursorKey).toBeNull() // still following the selection
    expect(result.current.cursor).toBe('a')
  })

  it('moves to an index as a keyboard affordance', () => {
    const { result } = renderHook(() => useRovingCursor(keys, 'a'))
    act(() => result.current.move(2))
    expect(result.current.cursorKey).toBe('c')
    expect(result.current.byKeyboard).toBe(true)
  })

  it('moves off the list ends onto no row', () => {
    const { result } = renderHook(() => useRovingCursor(keys, 'a'))
    act(() => result.current.move(9))
    expect(result.current.cursorKey).toBeNull()
  })

  it('aims at one row with the affordance named', () => {
    const { result } = renderHook(() => useRovingCursor(keys, null))
    act(() => result.current.aim('b', false))
    expect(result.current.cursorKey).toBe('b')
    expect(result.current.byKeyboard).toBe(false)
    act(() => result.current.markKeyboard())
    expect(result.current.byKeyboard).toBe(true)
    act(() => result.current.markPointer())
    expect(result.current.byKeyboard).toBe(false)
  })
})
