import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { useLaunchTarget } from './useLaunchTarget'
import type { SavedSession } from '../api/types'

const SAVED = {
  id: 'rec_1',
  target: '01TARGET0000000000001',
  blocked: false,
} as SavedSession

describe('useLaunchTarget', () => {
  it('launches new on an empty target', () => {
    const { result } = renderHook(() => useLaunchTarget([SAVED]))
    expect(result.current.launchTarget()).toEqual({ mode: 'new' })
    expect(result.current.refusal).toBe('')
  })

  it('resumes a saved recording by id', () => {
    const { result } = renderHook(() => useLaunchTarget([SAVED]))
    act(() => result.current.setTarget('rec_1'))
    expect(result.current.launchTarget()).toEqual({ mode: 'resume', target: SAVED.target })
  })

  it('creates a fresh session for a bare name', () => {
    const { result } = renderHook(() => useLaunchTarget([SAVED]))
    act(() => result.current.setTarget('  some-session  '))
    expect(result.current.launchTarget()).toEqual({ mode: 'session', target: 'some-session' })
  })

  it('stands down on a blocked recording', () => {
    const blocked = { ...SAVED, id: 'rec_2', blocked: true } as SavedSession
    const { result } = renderHook(() => useLaunchTarget([blocked]))
    act(() => result.current.setTarget('rec_2'))
    // the refusal names itself for the surface to render in place of the action
    expect(result.current.refusal).not.toBe('')
    expect(result.current.launchTarget().mode).toBe('resume')
  })

  it('trims for the match', () => {
    const { result } = renderHook(() => useLaunchTarget([SAVED]))
    act(() => result.current.setTarget(' rec_1 '))
    expect(result.current.trimmed).toBe('rec_1')
    expect(result.current.launchTarget().mode).toBe('resume')
  })
})
