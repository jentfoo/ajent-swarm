import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { useDraftReset } from './useDraftReset'

// a stable draft identity: the hook compares by identity, so inline literals
// would read as a new draft every render
const first = { id: 1 }

describe('useDraftReset', () => {
  it('resets for the first draft riding the mount', () => {
    const reset = vi.fn()
    renderHook(() => useDraftReset(first, reset))
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('resets once per new draft identity', () => {
    const reset = vi.fn()
    const second = { id: 2 }
    const { rerender } = renderHook(
      ({ draft }: { draft: { id: number } | null }) => useDraftReset(draft, reset),
      { initialProps: { draft: first } },
    )
    expect(reset).toHaveBeenCalledTimes(1)
    // the same draft identity never refires
    rerender({ draft: first })
    expect(reset).toHaveBeenCalledTimes(1)
    rerender({ draft: second })
    expect(reset).toHaveBeenCalledTimes(2)
  })

  it('never fires for an absent draft', () => {
    const reset = vi.fn()
    const { rerender } = renderHook(
      ({ draft }: { draft: { id: number } | null }) => useDraftReset(draft, reset),
      {
        initialProps: { draft: null },
      },
    )
    rerender({ draft: null })
    expect(reset).not.toHaveBeenCalled()
  })

  it('resumes firing when a draft lands after absence', () => {
    const reset = vi.fn()
    const landed = { id: 7 }
    const { rerender } = renderHook(
      ({ draft }: { draft: { id: number } | null }) => useDraftReset(draft, reset),
      { initialProps: { draft: null as { id: number } | null } },
    )
    expect(reset).not.toHaveBeenCalled()
    rerender({ draft: landed })
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('fires during the render it notices the swap in', () => {
    const calls: string[] = []
    const { rerender } = renderHook(
      ({ draft }: { draft: { id: number } | null }) => {
        useDraftReset(draft, () => calls.push(`reset-${draft?.id ?? 'none'}`))
        return calls.length
      },
      { initialProps: { draft: { id: 1 } as { id: number } | null } },
    )
    rerender({ draft: { id: 2 } })
    expect(calls).toEqual(['reset-1', 'reset-2'])
  })
})
