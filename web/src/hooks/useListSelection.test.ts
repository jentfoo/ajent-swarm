import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { linearRange, useListSelection } from './useListSelection'

// The selection model behind the focused rail and the sessions grid: a plain
// pick replaces, ctrl toggles and anchors, shift replaces the range from the
// anchor while ctrl picks outside it stay, add unions, and a dropped roster key
// prunes instead of resurfacing when the row returns.

describe('useListSelection', () => {
  it('replaces the selection on pick', () => {
    const { result } = renderHook(() => useListSelection(['a', 'b', 'c']))
    act(() => result.current.pick('b'))
    expect(result.current.selectedKeys).toEqual(['b'])
    expect(result.current.isSelected('b')).toBe(true)
    expect(result.current.isSelected('a')).toBe(false)
  })

  it('toggles rows and anchors the next range', () => {
    const { result } = renderHook(() => useListSelection(['a', 'b', 'c', 'd']))
    act(() => result.current.pick('b'))
    act(() => result.current.toggle('c'))
    expect(result.current.selectedKeys).toEqual(['b', 'c'])
    act(() => result.current.extendTo('d'))
    expect(result.current.selectedKeys).toEqual(['b', 'c', 'd'])
    act(() => result.current.extendTo('c'))
    expect(result.current.selectedKeys).toEqual(['b', 'c'])
    act(() => result.current.toggle('b'))
    expect(result.current.selectedKeys).toEqual(['c'])
  })

  it('drops a range-only row on toggle', () => {
    const { result } = renderHook(() => useListSelection(['a', 'b', 'c']))
    act(() => result.current.pick('a'))
    act(() => result.current.extendTo('c'))
    expect(result.current.selectedKeys).toEqual(['a', 'b', 'c'])
    act(() => result.current.toggle('b'))
    expect(result.current.selectedKeys).toEqual(['a', 'c'])
  })

  it('keeps hidden picks through add', () => {
    const { result } = renderHook(() => useListSelection(['a'], ['a', 'b']))
    act(() => result.current.toggle('b'))
    expect(result.current.selectedKeys).toEqual(['b'])
    act(() => result.current.add(['a']))
    expect(result.current.selectedKeys).toEqual(['b', 'a'])
  })

  it('prunes keys the roster drops', async () => {
    const { result, rerender } = renderHook(({ keep }) => useListSelection(keep, keep), {
      initialProps: { keep: ['a', 'b'] },
    })
    act(() => result.current.pick('a'))
    act(() => result.current.toggle('b'))
    expect(result.current.selectedKeys).toEqual(['a', 'b'])
    rerender({ keep: ['b'] })
    await waitFor(() => expect(result.current.selectedKeys).toEqual(['b']))
  })

  it('reports whether a modifier press was consumed', () => {
    const { result } = renderHook(() => useListSelection(['a', 'b', 'c']))
    act(() => result.current.pick('a'))
    let consumed = false
    act(() => {
      consumed = result.current.modifierClick('c', {
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
      })
    })
    expect(consumed).toBe(true)
    expect(result.current.selectedKeys).toEqual(['a', 'b', 'c'])
    act(() => {
      consumed = result.current.modifierClick('a', {
        shiftKey: false,
        ctrlKey: true,
        metaKey: false,
      })
    })
    expect(consumed).toBe(true)
    expect(result.current.selectedKeys).toEqual(['b', 'c'])
    act(() => {
      consumed = result.current.modifierClick('c', {
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
      })
    })
    expect(consumed).toBe(false)
  })

  it('clears on a click outside the rows and interactive chrome', () => {
    const button = document.createElement('button')
    const row = document.createElement('div')
    row.className = 'row'
    document.body.append(button, row)
    const { result } = renderHook(() =>
      useListSelection(['a', 'b'], ['a', 'b'], { dismissSelector: '.row' }),
    )
    act(() => result.current.pick('a'))
    act(() => {
      button.dispatchEvent(new Event('click', { bubbles: true }))
    })
    expect(result.current.selectedKeys).toEqual(['a'])
    act(() => {
      row.dispatchEvent(new Event('click', { bubbles: true }))
    })
    expect(result.current.selectedKeys).toEqual(['a'])
    act(() => {
      document.body.dispatchEvent(new Event('click', { bubbles: true }))
    })
    expect(result.current.selectedKeys).toEqual([])
    button.remove()
    row.remove()
  })

  it('slices a linear range in either direction', () => {
    expect(linearRange('c', 'a', ['a', 'b', 'c'])).toEqual(['a', 'b', 'c'])
    expect(linearRange('a', 'c', ['a', 'b', 'c'])).toEqual(['a', 'b', 'c'])
    expect(linearRange('x', 'a', ['a'])).toEqual(['a'])
  })
})
