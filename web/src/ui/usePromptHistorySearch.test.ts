import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { usePromptHistorySearch } from './usePromptHistorySearch'
import type { PromptRecall } from './promptSource'
import type { PromptEdit } from './usePromptHistorySearch'

function setup(recall?: PromptRecall, workspace = '~/proj') {
  const commits: PromptEdit[] = []
  const staged: PromptEdit[] = []
  const area = document.createElement('textarea')
  document.body.appendChild(area)
  const utils = renderHook(
    (props: { recall: PromptRecall | undefined }) =>
      usePromptHistorySearch({
        recall: props.recall,
        source: workspace === '' ? undefined : { kind: 'workspace', workspace },
        sourceKey: 'composer',
        areaRef: { current: area },
        commit: (next) => commits.push(next),
        stage: (next) => staged.push(next),
        readValue: () => area.value,
        disarm: () => {},
      }),
    { initialProps: { recall: recall ?? undefined } },
  )
  return { commits, staged, area, utils }
}

const LINES = ['deploy the api', 'review the docs', 'fix the bug']

describe('usePromptHistorySearch', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ items: LINES.map((text) => ({ text })) }))),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    document.body.replaceChildren()
  })

  it('starts closed and fetches nothing', () => {
    const { utils } = setup()
    expect(utils.result.current.searchOpen).toBe(false)
    expect(vi.mocked(fetch).mock.calls.length).toBe(0) // the read waits for first open
  })

  it('opens on demand and reads the source recall', async () => {
    const { utils } = setup()
    act(() => utils.result.current.openSearchOverlay())
    expect(utils.result.current.searchOpen).toBe(true)
    await waitFor(() => expect(utils.result.current.recallItems).toEqual(LINES))
  })

  it('filters as the query grows and accepts the match', async () => {
    const { commits, utils } = setup()
    act(() => utils.result.current.openSearchOverlay())
    await waitFor(() => expect(utils.result.current.recallItems).toEqual(LINES))
    let claimed = false
    act(() => {
      claimed = utils.result.current.routeSearchKey({
        key: 'd',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        nativeEvent: { isComposing: false },
        preventDefault: () => {},
      } as never)
    })
    expect(claimed).toBe(true)
    await waitFor(() => expect(utils.result.current.search?.matches.length).toBe(2))
    // Enter accepts without sending
    act(() => {
      utils.result.current.routeSearchKey({
        key: 'Enter',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        nativeEvent: { isComposing: false },
        preventDefault: () => {},
      } as never)
    })
    expect(utils.result.current.searchOpen).toBe(false)
    expect(commits).toHaveLength(1)
    expect(commits[0].value).toContain('deploy')
  })

  it('steps through matches with the arrows', async () => {
    const { utils } = setup()
    act(() => utils.result.current.openSearchOverlay())
    await waitFor(() => expect(utils.result.current.recallItems).toEqual(LINES))
    for (const key of ['e', 'ArrowDown']) {
      act(() => {
        utils.result.current.routeSearchKey({
          key,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          nativeEvent: { isComposing: false },
          preventDefault: () => {},
        } as never)
      })
    }
    await waitFor(() => expect(utils.result.current.search?.matches.length).toBe(3))
    // the arrow moved the row highlight down one visible row
    await waitFor(() => expect(utils.result.current.search?.cursor).toBe(1))
  })

  it('closes without an accept on an unclaimed key', async () => {
    const { staged, utils } = setup()
    act(() => utils.result.current.openSearchOverlay())
    await waitFor(() => expect(utils.result.current.searchOpen).toBe(true))
    let claimed = true
    act(() => {
      claimed = utils.result.current.routeSearchKey({
        key: 'PageUp',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        nativeEvent: { isComposing: false },
        preventDefault: () => {},
      } as never)
    })
    expect(claimed).toBe(false) // the press falls through to the field
    expect(utils.result.current.searchOpen).toBe(false)
    expect(staged).toHaveLength(1) // the held draft's caret re-lands
  })

  it('prefers a provided recall over the built-in fetch', async () => {
    const refresh = vi.fn()
    const recall: PromptRecall = {
      items: ['own history'],
      accept: (text) => text,
      refresh,
    }
    const { utils } = setup(recall)
    act(() => utils.result.current.openSearchOverlay())
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(utils.result.current.recallItems).toEqual(['own history'])
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBe(0))
  })
})
