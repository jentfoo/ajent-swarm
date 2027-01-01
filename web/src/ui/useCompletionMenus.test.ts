import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useCompletionMenus } from './useCompletionMenus'
import type { PromptEdit } from './usePromptHistorySearch'

function setup(overrides: Partial<Parameters<typeof useCompletionMenus>[0]> = {}) {
  const commits: PromptEdit[] = []
  const utils = renderHook(
    (props: Parameters<typeof useCompletionMenus>[0]) => {
      const menus = useCompletionMenus(props)
      return menus
    },
    {
      initialProps: {
        value: '@',
        caret: 1,
        sourceKey: 'composer',
        hasSource: true,
        sessionId: '01A',
        workspace: undefined,
        searchOpen: false,
        commit: (next: PromptEdit) => commits.push(next),
        onEnter: undefined,
        ...overrides,
      },
    },
  )
  return { commits, utils }
}

const FILES = [
  { path: 'src/', dir: true, label: 'src' },
  { path: 'README.md', dir: false, label: 'README.md' },
]

describe('useCompletionMenus', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ items: FILES }))),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('opens the @ menu once the debounced lookup lands', async () => {
    const { utils } = setup()
    await waitFor(() => expect(utils.result.current.atOpen).toBe(true))
    expect(utils.result.current.items).toHaveLength(2)
  })

  it('accepts the highlighted row through the draft path', async () => {
    const { commits, utils } = setup()
    await waitFor(() => expect(utils.result.current.atOpen).toBe(true))
    act(() => utils.result.current.acceptRow(0))
    expect(commits).toHaveLength(1)
    expect(commits[0].value).toBe('@src/') // a directory keeps its separator
    // a following Enter submits instead of completing again
    expect(utils.result.current.moved).toBe(false)
  })

  it('keeps the menu quiet without a source', async () => {
    const { utils } = setup({ hasSource: false })
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBe(0))
    expect(utils.result.current.atOpen).toBe(false)
  })

  it('opens the slash menu on a line-initial command', () => {
    const { utils } = setup({ value: '/mo', caret: 3 })
    expect(utils.result.current.commandOpen).toBe(true)
    expect(utils.result.current.commands.length).toBeGreaterThan(0)
  })

  it('hides a menu on Escape until its query changes', async () => {
    const { utils } = setup()
    await waitFor(() => expect(utils.result.current.atOpen).toBe(true))
    let claimed = false
    act(() => {
      claimed = utils.result.current.handleMenuKey({
        key: 'Escape',
        preventDefault: () => {},
        nativeEvent: { isComposing: false },
        shiftKey: false,
      } as never)
    })
    expect(claimed).toBe(true)
    expect(utils.result.current.atOpen).toBe(false)
    // the dismissal identity rides the query, a changed query reopens
    expect(utils.result.current.itemKey).toContain('composer')
  })

  it('re-completes on demand after a dismissal', async () => {
    const { utils } = setup()
    await waitFor(() => expect(utils.result.current.atOpen).toBe(true))
    act(() => utils.result.current.dismiss(utils.result.current.itemKey))
    expect(utils.result.current.atOpen).toBe(false)
    act(() => utils.result.current.recomplete())
    await waitFor(() => expect(utils.result.current.atOpen).toBe(true))
  })

  it('claims arrow keys to move the highlight', async () => {
    const { utils } = setup()
    await waitFor(() => expect(utils.result.current.atOpen).toBe(true))
    let down = false
    act(() => {
      down = utils.result.current.handleMenuKey({
        key: 'ArrowDown',
        preventDefault: () => {},
        nativeEvent: { isComposing: false },
        shiftKey: false,
      } as never)
    })
    expect(down).toBe(true)
    expect(utils.result.current.highlight).toBe(1)
    expect(utils.result.current.moved).toBe(true)
  })

  it('leaves an un-moved Enter unclaimed', async () => {
    const { utils } = setup()
    await waitFor(() => expect(utils.result.current.atOpen).toBe(true))
    const enter = utils.result.current.handleMenuKey({
      key: 'Enter',
      preventDefault: () => {},
      nativeEvent: { isComposing: false },
      shiftKey: false,
    } as never)
    expect(enter).toBe(false)
  })

  it('serves a moved Enter through onEnter with the accepted draft', async () => {
    const onEnter = vi.fn()
    const { utils } = setup({ onEnter })
    await waitFor(() => expect(utils.result.current.atOpen).toBe(true))
    act(() => utils.result.current.hover(0))
    let enter = false
    act(() => {
      enter = utils.result.current.handleMenuKey({
        key: 'Enter',
        preventDefault: () => {},
        nativeEvent: { isComposing: false },
        shiftKey: false,
      } as never)
    })
    expect(enter).toBe(true)
    expect(onEnter).toHaveBeenCalledWith('@src/')
  })
})
