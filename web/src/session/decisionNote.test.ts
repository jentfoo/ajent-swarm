import { renderHook, act } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import {
  isPermitDialog,
  permitChoices,
  pickPermitOption,
  usePermitNoteAutoAnswer,
} from './decisionNote'
import type { InteractionPending } from '../api/types'

vi.mock('../api/endpoints', () => ({
  sessions: { resolve: vi.fn(async () => ({})) },
}))

// Matching keys on the barrier's rendered labels, not the kind hint, and
// tolerates wording drift case-insensitively (decisionNote.ts).

const withOptions = (options?: string[]): InteractionPending => ({
  id: 1,
  kind: 'decision',
  prompt: 'Allow `rm` tool call?',
  options,
})

describe('isPermitDialog', () => {
  const cases: { name: string; options?: string[]; want: boolean }[] = [
    {
      name: 'matches barrier option labels',
      options: ['Allow', 'Allow with note', 'Allow `rm` for session', 'Deny'],
      want: true,
    },
    {
      name: 'matches without session memory',
      options: ['Allow', 'Allow with note', 'Deny'],
      want: true,
    },
    {
      name: 'matches with the mode switch option',
      options: ['Allow', 'Allow with note', 'Switch to auto+write and allow', 'Deny'],
      want: true,
    },
    {
      name: 'matches case insensitively',
      options: ['ALLOW WITH NOTE', 'deny'],
      want: true,
    },
    { name: 'rejects non permit options', options: ['yes', 'no'], want: false },
    { name: 'rejects plain confirm options', options: ['Approve', 'Reject'], want: false },
    { name: 'false without options', want: false },
  ]

  for (const tc of cases) {
    it(tc.name, () => {
      expect(isPermitDialog(withOptions(tc.options))).toBe(tc.want)
    })
  }
})

describe('usePermitNoteAutoAnswer', () => {
  // the auto-answer keys the follow-up ask by prompt, so the matching rule
  // rides the hook's public path
  const noteAsk = (prompt: string): InteractionPending => ({
    id: 7,
    kind: 'decision',
    prompt,
    text: true,
  })

  it('answers a deny reason ask from the recorded intent', async () => {
    const endpoints = await import('../api/endpoints')
    const resolve = vi.mocked(endpoints.sessions.resolve)
    const answered = vi.fn()
    const dialogs = [noteAsk('Add a Reason For Denying:')]
    const { result, rerender } = renderHook(
      ({ list }: { list: InteractionPending[] }) =>
        usePermitNoteAutoAnswer('s1', list, answered, vi.fn()),
      { initialProps: { list: dialogs } },
    )
    act(() => result.current.recordIntent(7, 'because', true))
    // a fresh stream frame re-runs the scan with the intent recorded
    rerender({ list: [...dialogs] })

    // the ask is suppressed while its answer posts
    await vi.waitFor(() => expect(resolve).toHaveBeenCalled())
    expect(resolve).toHaveBeenCalledWith('s1', { dialogId: 7, text: 'because' })
    expect(answered).toHaveBeenCalledWith(7)
  })

  it('leaves unrelated prompts for hand answering', () => {
    const answered = vi.fn()
    const { result } = renderHook(() =>
      usePermitNoteAutoAnswer('s1', [noteAsk('Pick a branch to restore')], answered, vi.fn()),
    )
    act(() => result.current.recordIntent(7, 'because', true))
    expect(result.current.suppressed.has(7)).toBe(false)
  })
})

const plainPermit = ['Allow', 'Allow with note', 'Deny']
const sessionPermit = ['Allow', 'Allow with note', 'Allow `rm` for session', 'Deny']
const switchPermit = [
  'Allow',
  'Allow with note',
  'Switch to auto+write and allow',
  'Allow `rm` for session',
  'Deny',
]

describe('permitChoices', () => {
  it('hides allow-with-note keeping answer indexes', () => {
    expect(permitChoices(plainPermit)).toEqual([
      { label: 'Allow', index: 0 },
      { label: 'Deny', index: 2 },
    ])
  })

  it('keeps the session option beside allow and deny', () => {
    expect(permitChoices(sessionPermit)).toEqual([
      { label: 'Allow', index: 0 },
      { label: 'Allow `rm` for session', index: 2 },
      { label: 'Deny', index: 3 },
    ])
  })

  it('keeps the mode switch option in place', () => {
    expect(permitChoices(switchPermit)).toEqual([
      { label: 'Allow', index: 0 },
      { label: 'Switch to auto+write and allow', index: 2 },
      { label: 'Allow `rm` for session', index: 3 },
      { label: 'Deny', index: 4 },
    ])
  })

  it('hides case-insensitive wording drift', () => {
    expect(permitChoices(['allow', 'ALLOW WITH NOTE', 'deny'])).toEqual([
      { label: 'allow', index: 0 },
      { label: 'deny', index: 2 },
    ])
  })
})

describe('pickPermitOption', () => {
  it('deny records a denial intent even bare', () => {
    expect(pickPermitOption(plainPermit, 2, '')).toEqual({ index: 2, deny: true })
  })

  it('bare allow answers as-is with no intent', () => {
    expect(pickPermitOption(plainPermit, 0, '')).toEqual({ index: 0 })
  })

  it('typed note rides allow as allow-with-note', () => {
    expect(pickPermitOption(plainPermit, 0, 'only inside build/')).toEqual({
      index: 1,
      deny: false,
    })
  })

  it('session allow ignores a typed note', () => {
    expect(pickPermitOption(sessionPermit, 2, 'one off')).toEqual({ index: 2 })
  })

  it('mode switch ignores a typed note', () => {
    expect(pickPermitOption(switchPermit, 2, 'only inside build/')).toEqual({ index: 2 })
  })

  it('bare mode switch answers as-is', () => {
    expect(pickPermitOption(switchPermit, 2, '')).toEqual({ index: 2 })
  })

  it('answers plainly without an allow-with-note option', () => {
    expect(pickPermitOption(['Allow', 'Deny'], 0, 'note')).toEqual({ index: 0 })
  })
})
