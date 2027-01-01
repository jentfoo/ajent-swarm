import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { useTranscriptFind } from './useTranscriptFind'
import type { TranscriptFind } from './useTranscriptFind'
import type { DerivedBlock } from '../state/derive'

const BLOCKS: DerivedBlock[] = [
  { kind: 'user', id: 'u1', text: 'hello world', images: [] },
  { kind: 'notice', id: 'n1', level: 'info', text: 'hello again' },
  { kind: 'user', id: 'u2', text: 'nothing here', images: [] },
]

function setup(blocks: DerivedBlock[] = BLOCKS) {
  const scrollTo = vi.fn()
  let firstVisible = 0
  const utils = renderHook(
    ({ blocks }: { blocks: DerivedBlock[] }) =>
      useTranscriptFind(blocks, new Map(), scrollTo, () => firstVisible),
    { initialProps: { blocks } },
  )
  return { scrollTo, utils, setFirstVisible: (v: number) => (firstVisible = v) }
}

// activeBlock reads the active hit's block id off the index, undefined with
// no selection.
function activeBlock(find: TranscriptFind): string | undefined {
  return find.matches[find.activeIdx]?.blockId
}

describe('useTranscriptFind', () => {
  it('stays closed until a query arrives', () => {
    const { utils } = setup()
    expect(utils.result.current.query).toBeNull()
    expect(utils.result.current.matches).toEqual([])
    expect(utils.result.current.activeIdx).toBe(-1)
  })

  it('selects the nearest hit on open and on query change', () => {
    const { utils, setFirstVisible } = setup()
    setFirstVisible(2) // reading the bottom row
    act(() => utils.result.current.setQuery('hello'))
    expect(utils.result.current.matches).toHaveLength(2)
    // the nearest hit at or after row 2, else the latest
    expect(activeBlock(utils.result.current)).toBe('n1')
    act(() => utils.result.current.setQuery('nothing'))
    expect(utils.result.current.matches).toHaveLength(1)
    expect(activeBlock(utils.result.current)).toBe('u2')
  })

  it('keeps the nearest survivor when a hit vanishes', () => {
    const { utils } = setup()
    act(() => utils.result.current.setQuery('hello'))
    expect(activeBlock(utils.result.current)).toBe('u1')
    // the block holding the active hit leaves the transcript
    const shrunk = BLOCKS.filter((b) => b.id !== 'u1')
    act(() => utils.rerender({ blocks: shrunk }))
    // the remaining hit took over, the count stays truthful
    expect(activeBlock(utils.result.current)).toBe('n1')
    expect(utils.result.current.activeIdx).toBe(0)
  })

  it('steps forward and wraps', () => {
    const { utils } = setup()
    act(() => utils.result.current.setQuery('hello'))
    expect(activeBlock(utils.result.current)).toBe('u1')
    act(() => utils.result.current.step(1))
    expect(activeBlock(utils.result.current)).toBe('n1')
    act(() => utils.result.current.step(1)) // wraps to the first hit
    expect(activeBlock(utils.result.current)).toBe('u1')
  })

  it('steps backward and wraps', () => {
    const { utils } = setup()
    act(() => utils.result.current.setQuery('hello'))
    act(() => utils.result.current.step(-1)) // wraps back to the last hit
    expect(activeBlock(utils.result.current)).toBe('n1')
  })

  it('scrolls each freshly targeted match once', () => {
    const { scrollTo, utils } = setup()
    act(() => utils.result.current.setQuery('hello'))
    expect(scrollTo).toHaveBeenCalledTimes(1)
    // stepping inside one row retargets nothing... a new row does
    act(() => utils.result.current.step(1))
    expect(scrollTo).toHaveBeenCalledTimes(2)
    // reconciliation keeping the same hit never moves the reader
    utils.rerender({ blocks: BLOCKS })
    expect(scrollTo).toHaveBeenCalledTimes(2)
  })

  it('close clears the query and rescrolls on reopen', () => {
    const { scrollTo, utils } = setup()
    act(() => utils.result.current.setQuery('hello'))
    act(() => utils.result.current.close())
    expect(utils.result.current.query).toBeNull()
    expect(utils.result.current.matches).toEqual([])
    expect(utils.result.current.activeIdx).toBe(-1)
    act(() => utils.result.current.setQuery('hello'))
    expect(scrollTo).toHaveBeenCalledTimes(2) // reopening rescrolls its target
  })

  it('drops the selection when no match survives a query', () => {
    const { utils } = setup()
    act(() => utils.result.current.setQuery('hello'))
    act(() => utils.result.current.setQuery('zzz'))
    expect(utils.result.current.matches).toEqual([])
    expect(utils.result.current.activeIdx).toBe(-1)
  })
})
