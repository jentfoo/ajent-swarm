import { describe, expect, it } from 'vitest'

import { endedBanner } from './phases'
import type { SessionStatus } from '../api/types'

// The one banner derivation both session surfaces consume, pinning it here
// keeps desktop and mobile copy from drifting apart again (phases.tsx).

type Row = Pick<SessionStatus, 'state' | 'detail'> | undefined

describe('endedBanner', () => {
  it.each<[string, 'live' | 'ended', string | undefined, boolean, string]>([
    ['hides a live session without exit', 'live', undefined, false, 'Session ended.'],
    ['shows on the settled phase', 'ended', undefined, true, 'Session ended.'],
    ['shows before the phase settles', 'live', 'sigterm', true, 'Session ended: sigterm.'],
    ['empty reason keeps plain copy', 'ended', '', true, 'Session ended.'],
  ])('%s', (_name, phase, reason, show, text) => {
    expect(endedBanner(phase, reason)).toEqual({ show, text })
  })

  // The roster row carries the banner for a deep link to a session no actor
  // serves: its stream never settles a phase nor applies an exit event.
  it.each<[string, 'live' | 'connecting' | 'ended', string | undefined, Row, boolean, string]>([
    [
      'a recorded exit carries the banner',
      'connecting',
      undefined,
      { state: 'exited', detail: 'exit status 1' },
      true,
      'Session ended: exit status 1.',
    ],
    [
      'a recorded exit without a note reads plain',
      'connecting',
      undefined,
      { state: 'exited' },
      true,
      'Session ended.',
    ],
    [
      'a live stream outranks the stale row',
      'live',
      undefined,
      { state: 'exited', detail: 'exit status 1' },
      false,
      'Session ended.',
    ],
    [
      'a live roster row carries nothing',
      'connecting',
      undefined,
      { state: 'online' },
      false,
      'Session ended.',
    ],
    [
      'the recorded note fills a settled banner without a reason',
      'ended',
      undefined,
      { state: 'exited', detail: 'exit status 1' },
      true,
      'Session ended: exit status 1.',
    ],
    [
      'the stream exit outranks the recorded note',
      'connecting',
      'sigterm',
      { state: 'exited', detail: 'exit status 1' },
      true,
      'Session ended: sigterm.',
    ],
  ])('%s', (_name, phase, reason, row, show, text) => {
    expect(endedBanner(phase, reason, row)).toEqual({ show, text })
  })
})
