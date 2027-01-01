import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { useLoadOlderAnchored } from './useLoadOlderAnchored'

const BLOCKS = [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }] as unknown as Parameters<
  typeof useLoadOlderAnchored
>[0]['blocks']

function setup(loadOlder: () => Promise<unknown>, blocks = BLOCKS) {
  const scrollToIndex = vi.fn()
  const setStuck = vi.fn()
  const settle = vi.fn()
  // the virtualizer instance is stable in the real view, the anchor effect
  // keys on it
  const virtualizer = { scrollToIndex }
  const utils = renderHook(
    ({ blocks }: { blocks: typeof BLOCKS }) =>
      useLoadOlderAnchored({
        loadOlder: loadOlder as Parameters<typeof useLoadOlderAnchored>[0]['loadOlder'],
        blocks,
        virtualizer,
        setStuck,
        settle,
      }),
    { initialProps: { blocks } },
  )
  return { scrollToIndex, setStuck, settle, utils }
}

describe('useLoadOlderAnchored', () => {
  it('anchors the first block and restores to it after the page lands', async () => {
    const { scrollToIndex, setStuck, settle, utils } = setup(async () => ({ kind: 'loaded' }))
    act(() => utils.result.current.load())
    expect(utils.result.current.pending).toBe(true)
    expect(setStuck).toHaveBeenCalledWith(false) // autoscroll disengages to read
    // the page prepends: the anchor block moves down the list
    const prepended = [{ id: 'b0' }, ...BLOCKS] as typeof BLOCKS
    act(() => utils.rerender({ blocks: prepended }))
    await waitFor(() => expect(utils.result.current.pending).toBe(false))
    // the anchor restored to the previously-first block at its new index
    expect(scrollToIndex).toHaveBeenCalledWith(1, { align: 'start' })
    // the restore re-sticks a caller whose scroll never fires
    expect(settle).toHaveBeenCalled()
  })

  it('keeps the anchor through churn before the page lands', async () => {
    const { scrollToIndex, utils } = setup(async () => ({ kind: 'loaded' }))
    act(() => utils.result.current.load())
    // a tool event appends: block identity moves but the first block holds
    act(() => utils.rerender({ blocks: [...BLOCKS, { id: 'b4' }] as typeof BLOCKS }))
    expect(scrollToIndex).not.toHaveBeenCalled()

    // the page prepends and the anchor restores to its new index
    const prepended = [{ id: 'b0' }, ...BLOCKS] as typeof BLOCKS
    act(() => utils.rerender({ blocks: prepended }))
    expect(scrollToIndex).toHaveBeenCalledWith(1, { align: 'start' })
  })

  it('paints a failed page', async () => {
    const failing = vi.fn(async () => ({ kind: 'failed', message: 'socket lost' }))
    const { utils } = setup(failing)
    act(() => utils.result.current.load())
    await waitFor(() => expect(utils.result.current.error).toBe('socket lost'))
    // the failed page drops its anchor: no restore fires
  })

  it('settles a dry page that changes no blocks', async () => {
    const { settle, utils } = setup(async () => ({ kind: 'dry' }))
    act(() => utils.result.current.load())
    await waitFor(() => expect(utils.result.current.pending).toBe(false))
    expect(settle).toHaveBeenCalled()
  })

  it('skips the restore when the anchor vanished', async () => {
    const { scrollToIndex, utils } = setup(async () => ({ kind: 'loaded' }))
    act(() => utils.result.current.load())
    // the page lands without the anchor block deriving anymore
    act(() => utils.rerender({ blocks: [{ id: 'bx' }] as typeof BLOCKS }))
    await waitFor(() => expect(utils.result.current.pending).toBe(false))
    // the anchor block b1 no longer derives to a block
    expect(scrollToIndex).not.toHaveBeenCalled()
  })
})
