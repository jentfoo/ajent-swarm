import { describe, expect, it } from 'vitest'

import { resetSessionDrag, sessionDrag, useGroupDropTarget, useSessionDrag } from './dndContext'
import { act, fireEvent, render, renderHook } from '@testing-library/react'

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

describe('useGroupDropTarget', () => {
  function Target({ id }: { id: string }) {
    const target = useGroupDropTarget(id, { enabled: true, onDropped: () => {} })
    return (
      <div
        data-over={target.over}
        {...target.dragOverProps}
        {...target.dragLeaveProps}
        {...target.dropProps}
      />
    )
  }

  it('clears a stale over highlight when the drag ends elsewhere', () => {
    const view = render(<Target id="01A" />)
    const target = view.container.firstElementChild as HTMLElement

    act(() => sessionDrag.begin('01A'))
    fireEvent.dragOver(target, { dataTransfer: { dropEffect: 'none' } })
    expect(target.dataset.over).toBe('true')

    // the drag cancels away from this row: the shared store empties and the
    // highlight must not survive it
    act(() => sessionDrag.end())
    expect(target.dataset.over).toBe('false')
  })
})
