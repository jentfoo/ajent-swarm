import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { defaultDraft } from './jobDraft'
import { useJobDraftForm } from './useJobDraftForm'
import type { JobDraft } from './jobDraft'

const SEED: JobDraft = { ...defaultDraft(), name: 'nightly', prompt: 'run' }

function validate(): Record<string, string> {
  return {}
}

describe('useJobDraftForm', () => {
  it('opens clean and patches the draft with the source pinned', () => {
    const { result } = renderHook(() => useJobDraftForm(SEED, validate))
    expect(result.current.dirty).toBe(false)
    act(() => result.current.patch({ name: 'changed' }))
    expect(result.current.draft.name).toBe('changed')
    expect(result.current.dirty).toBe(true)
    // the source never moves with the draft
    expect(result.current.source.name).toBe('nightly')
  })
})
