import { describe, expect, it } from 'vitest'

import { resetSessionDrag, sessionDrag, useSessionDrag } from './dndContext'
import { act, renderHook } from '@testing-library/react'

describe('sessionDrag store', () => {
  it('begins and ends the drag for every reader', () => {
    const { result } = renderHook(() => useSessionDrag())
    expect(result.current.dragging).toBeNull()

    act(() => sessionDrag.begin('01A'))
    expect(result.current.dragging).toEqual({ lead: '01A', ids: ['01A'] })

    act(() => sessionDrag.end())
    expect(result.current.dragging).toBeNull()
  })

  it('a fresh begin replaces the dragged sessions', () => {
    const { result } = renderHook(() => useSessionDrag())
    act(() => sessionDrag.begin('01A'))
    act(() => sessionDrag.begin('01B', ['01C']))
    expect(result.current.dragging).toEqual({ lead: '01B', ids: ['01B', '01C'] })
    act(() => resetSessionDrag())
  })

  it('collapses the carried selection to one id per session, lead first', () => {
    const { result } = renderHook(() => useSessionDrag())

    // twins repeat a session id and the caller's list may restate or omit
    // the grabbed row: the store dedupes either way, lead included
    act(() => sessionDrag.begin('01B', ['01A', '01B', '01A']))
    expect(result.current.dragging).toEqual({ lead: '01B', ids: ['01B', '01A'] })
    act(() => resetSessionDrag())
  })
})
