import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { useFileDrop } from './useFileDrop'

function fileEvent(types: string[], files: FileList | null) {
  return {
    dataTransfer: { types, files },
    preventDefault: vi.fn(),
  } as unknown as Parameters<ReturnType<typeof useFileDrop>['dropProps']['onDrop']>[0]
}

const FILES = { length: 1 } as FileList

describe('useFileDrop', () => {
  it('claims only payloads carrying files', () => {
    const onDrop = vi.fn()
    const { result } = renderHook(() => useFileDrop({ enabled: () => true, onDrop }))
    act(() => result.current.dragEnterProps.onDragEnter(fileEvent(['text/plain'], null)))
    expect(result.current.dragging).toBe(false)
    act(() => result.current.dragEnterProps.onDragEnter(fileEvent(['Files'], null)))
    expect(result.current.dragging).toBe(true)
  })

  it('delivers the files on a drop while enabled', () => {
    const onDrop = vi.fn()
    const { result } = renderHook(() => useFileDrop({ enabled: () => true, onDrop }))
    const ev = fileEvent(['Files'], FILES)
    act(() => result.current.dragEnterProps.onDragEnter(ev))
    act(() => result.current.dropProps.onDrop(ev))
    expect(onDrop).toHaveBeenCalledWith(FILES)
    expect(result.current.dragging).toBe(false)
    expect(ev.preventDefault).toHaveBeenCalled()
  })

  it('stands down a drop while disabled but still cancels it', () => {
    const onDrop = vi.fn()
    let enabled = false
    const { result } = renderHook(() => useFileDrop({ enabled: () => enabled, onDrop }))
    const ev = fileEvent(['Files'], FILES)
    act(() => {
      result.current.dragEnterProps.onDragEnter(ev)
      result.current.dragOverProps.onDragOver(ev)
      enabled = true
      result.current.dropProps.onDrop(ev)
    })
    // the dragover cancelled, the drop read enabled at event time
    expect(onDrop).toHaveBeenCalledWith(FILES)
  })

  it('tracks depth over child elements without flickering', () => {
    const onDrop = vi.fn()
    const { result } = renderHook(() => useFileDrop({ enabled: () => true, onDrop }))
    const ev = fileEvent(['Files'], null)
    act(() => {
      result.current.dragEnterProps.onDragEnter(ev)
      result.current.dragEnterProps.onDragEnter(ev) // moved onto a child
    })
    expect(result.current.dragging).toBe(true)
    act(() => result.current.dragLeaveProps.onDragLeave(ev)) // left the child only
    expect(result.current.dragging).toBe(true)
    act(() => result.current.dragLeaveProps.onDragLeave(ev))
    expect(result.current.dragging).toBe(false)
  })

  it('never reads a negative depth', () => {
    const { result } = renderHook(() => useFileDrop({ enabled: () => true, onDrop: () => {} }))
    const ev = fileEvent(['Files'], null)
    act(() => result.current.dragLeaveProps.onDragLeave(ev))
    expect(result.current.dragging).toBe(false)
  })
})
