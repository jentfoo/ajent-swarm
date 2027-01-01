import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useStickToBottom } from './useStickToBottom'

// mountStick renders a scroller and content pair jsdom can scroll: the
// scroller gets a fixed clientHeight and the content a scrollHeight that
// exceeds it.
function mountStick(contentHeight: number) {
  const scroller = document.createElement('div')
  const content = document.createElement('div')
  scroller.appendChild(content)
  document.body.appendChild(scroller)
  Object.defineProperty(scroller, 'clientHeight', { value: 400, configurable: true })
  Object.defineProperty(scroller, 'scrollHeight', {
    value: contentHeight,
    configurable: true,
  })
  Object.defineProperty(scroller, 'scrollTop', {
    value: 0,
    writable: true,
    configurable: true,
  })
  const utils = renderHook(() =>
    useStickToBottom({ current: scroller }, { current: content }, { contentRev: 0 }),
  )
  return { scroller, utils }
}

describe('useStickToBottom', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    document.body.replaceChildren()
  })

  it('lands pinned at the latest row', () => {
    const { scroller, utils } = mountStick(1000)
    expect(utils.result.current.stuck).toBe(true)
    expect(scroller.scrollTop).toBe(1000) // scrolled to the tail on mount
    expect(utils.result.current.unread).toBe(false)
  })

  it('disengages on a user scroll up and shows the pill', () => {
    const { scroller, utils } = mountStick(1000)
    // the landing scroll settles the last-top baseline
    act(() => utils.result.current.onScroll())
    // a wheel-up arms the following scroll event as user-driven
    scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
    act(() => {
      scroller.scrollTop = 100
      utils.result.current.onScroll()
    })
    expect(utils.result.current.stuck).toBe(false)
  })

  it('keeps measurement corrections pinned', () => {
    const { scroller, utils } = mountStick(1000)
    // no wheel-up armed it: the scroll reads as the observer's correction
    act(() => {
      scroller.scrollTop = 100
      utils.result.current.onScroll()
    })
    expect(utils.result.current.stuck).toBe(true)
  })

  it('re-engages at the bottom and clears the unread mark', () => {
    const { scroller, utils } = mountStick(1000)
    act(() => utils.result.current.onScroll())
    scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
    act(() => {
      scroller.scrollTop = 100
      utils.result.current.onScroll()
    })
    expect(utils.result.current.stuck).toBe(false)
    // content lands while unstuck: the mark rises
    act(() => utils.result.current.setStuck(false))
    act(() => {
      scroller.scrollTop = 600 // within the stick gap of the tail
      utils.result.current.onScroll()
    })
    expect(utils.result.current.stuck).toBe(true)
    expect(utils.result.current.unread).toBe(false)
  })

  it('jumps to latest through the pill', () => {
    const { scroller, utils } = mountStick(1000)
    act(() => utils.result.current.setStuck(false))
    expect(utils.result.current.stuck).toBe(false)
    act(() => utils.result.current.jumpToLatest())
    expect(utils.result.current.stuck).toBe(true)
    expect(scroller.scrollTop).toBe(1000)
  })

  it('raises unread for content landing while unstuck', () => {
    const scroller = document.createElement('div')
    const content = document.createElement('div')
    scroller.appendChild(content)
    document.body.appendChild(scroller)
    Object.defineProperty(scroller, 'clientHeight', { value: 400, configurable: true })
    Object.defineProperty(scroller, 'scrollHeight', { value: 1000, configurable: true })
    Object.defineProperty(scroller, 'scrollTop', { value: 0, writable: true, configurable: true })
    const { result, rerender } = renderHook(
      ({ contentRev }: { contentRev: number }) =>
        useStickToBottom({ current: scroller }, { current: content }, { contentRev }),
      { initialProps: { contentRev: 0 } },
    )
    act(() => result.current.setStuck(false))
    rerender({ contentRev: 3 })
    expect(result.current.unread).toBe(true)
    // seeing it clears the mark
    act(() => result.current.setStuck(true))
    expect(result.current.unread).toBe(false)
  })
})
