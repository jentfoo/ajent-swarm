import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { useKillYank, useRecallBrowse } from './useRecallBrowse'
import type { PromptEdit } from './usePromptHistorySearch'

const ITEMS = ['newest prompt', 'middle prompt', 'oldest prompt']

describe('useRecallBrowse', () => {
  function setup(items = ITEMS) {
    const commits: PromptEdit[] = []
    let value = ''
    const utils = renderHook(
      (props: { items: readonly string[] }) =>
        useRecallBrowse({
          items: props.items,
          value,
          readValue: () => value,
          commit: (next) => {
            value = next.value
            commits.push(next)
          },
        }),
      { initialProps: { items } },
    )
    return { commits, utils, setValue: (v: string) => (value = v) }
  }

  it('arms only on an up arrow with items', () => {
    const { utils } = setup()
    expect(utils.result.current.recallStep(-1)).toBe(false) // down never arms
  })

  it('recalls older entries newest first', () => {
    const { commits, utils } = setup()
    act(() => utils.result.current.recallStep(1))
    expect(commits[0].value).toBe('newest prompt')
    act(() => utils.result.current.recallStep(1))
    expect(commits[1].value).toBe('middle prompt')
  })

  it('walks back to the held draft past the newest', () => {
    const { commits, utils } = setup()
    act(() => utils.result.current.recallStep(1))
    act(() => utils.result.current.recallStep(-1))
    expect(commits[1].value).toBe('') // the draft came back
    // the episode ended: a further down press is unclaimed
    expect(utils.result.current.recallStep(-1)).toBe(false)
  })

  it('holds at the oldest entry', () => {
    const { commits, utils } = setup()
    act(() => {
      utils.result.current.recallStep(1)
      utils.result.current.recallStep(1)
      utils.result.current.recallStep(1)
    })
    const at = commits.length
    act(() => utils.result.current.recallStep(1))
    expect(commits.length).toBe(at) // already holding the oldest prompt
  })

  it('disarms on any non-recall replacement', () => {
    const { utils, setValue } = setup()
    act(() => utils.result.current.recallStep(1))
    // an edit landed outside the recall path
    setValue('typed fresh')
    act(() => utils.rerender({ items: ITEMS }))
    // the edge arrow must never restore held state over fresh content
    expect(utils.result.current.recallStep(-1)).toBe(false)
  })

  it('re-arms a fresh episode from the newest entry', () => {
    const { commits, utils } = setup()
    act(() => {
      utils.result.current.recallStep(1)
      utils.result.current.recallStep(-1)
    })
    act(() => utils.result.current.recallStep(1))
    expect(commits[commits.length - 1].value).toBe('newest prompt')
  })
})

describe('useKillYank', () => {
  function setup(initial = 'line one\nline two') {
    const commits: PromptEdit[] = []
    let value = initial
    const utils = renderHook(
      (props: { value: string }) =>
        useKillYank({
          value: props.value,
          commit: (next) => {
            value = next.value
            commits.push(next)
          },
        }),
      { initialProps: { value } },
    )
    return { commits, utils, setValue: (v: string) => (value = v) }
  }

  const state = (value: string, caret = value.length) => ({
    value,
    selectionStart: caret,
    selectionEnd: caret,
  })

  it('kills to the line end and yanks it back', () => {
    const { commits, utils, setValue } = setup()
    act(() => utils.result.current.applyKillKey('k', state('line one\nline two', 9)))
    // the kill takes the caret's line tail, the caret stays put
    expect(commits[0].value).toBe('line one\n')
    // an outside edit drops the snapshot
    setValue('joined')
    act(() => utils.rerender({ value: 'joined' }))
    act(() => utils.result.current.applyKillKey('y', state('joined')))
    expect(commits).toHaveLength(1) // nothing came back
  })

  it('yanks the last kill once', () => {
    const { commits, utils } = setup()
    act(() => utils.result.current.applyKillKey('k', state('hello world', 5)))
    expect(commits[0].value).toBe('hello')
    act(() => utils.result.current.applyKillKey('y', state('hello')))
    expect(commits[1].value).toBe('hello world')
    // the restore consumed the snapshot
    act(() => utils.result.current.applyKillKey('y', state('hello world')))
    expect(commits).toHaveLength(2)
  })

  it('kills the whole line start with Ctrl+U', () => {
    const { commits, utils } = setup()
    act(() => utils.result.current.applyKillKey('u', state('hello world', 5)))
    expect(commits[0].value).toBe(' world')
  })

  it('keeps an older snapshot when a kill touches nothing', () => {
    const { commits, utils } = setup()
    act(() => utils.result.current.applyKillKey('k', state('word\n', 4)))
    expect(commits[0].value).toBe('word')
    // an empty kill touches nothing, the held snapshot stays
    act(() => utils.result.current.applyKillKey('k', state('word', 4)))
    expect(commits).toHaveLength(1)
    act(() => utils.result.current.applyKillKey('y', state('word')))
    expect(commits[1].value).toBe('word\n')
  })
})
