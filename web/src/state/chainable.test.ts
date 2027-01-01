import { describe, expect, it } from 'vitest'

import { chainableSessions } from './chainable'
import type { SessionStatus } from '../api/types'

// The chain target picker lists every session a chain can deliver into. A
// one-shot takes no delivery, however reachable its stream looks, and a
// target the server would refuse anyway never lands on the list: one already
// chained into, or one whose link closes a loop behind the parent.

function session(overrides: Partial<SessionStatus>): SessionStatus {
  return {
    sessionId: '01X',
    state: 'online',
    seatHeld: false,
    seatOurs: false,
    running: false,
    idle: true,
    queued: 0,
    openInteractions: 0,
    spawnedBy: 'external',
    ...overrides,
  }
}

const PARENT = '01PARENT000000000'
const PLAIN = '01PLAIN0000000000'

describe('chainableSessions', () => {
  it('excludes occupied and loop targets', () => {
    const sessions = [
      session({ sessionId: PARENT, title: 'parent', chainedOn: '01ROOT000000000' }),
      session({ sessionId: PLAIN, title: 'plain' }),
      session({ sessionId: '01CHAINED00000000', title: 'chained', chainedOn: '01UP0000000000' }),
      session({ sessionId: '01ROOT000000000', title: 'root' }),
    ]
    // plain takes a delivery, chained already takes one, and root sits above
    // the parent so linking back closes a loop
    const targets = chainableSessions(sessions, PARENT)
    expect(targets.map((s) => s.sessionId)).toEqual([PLAIN])
  })

  it('excludes a deep loop target', () => {
    const sessions = [
      session({ sessionId: PARENT, title: 'parent', chainedOn: '01MID0000000000' }),
      session({ sessionId: '01MID0000000000', title: 'mid', chainedOn: '01ROOT000000000' }),
      session({ sessionId: '01ROOT000000000', title: 'root' }),
      session({ sessionId: PLAIN, title: 'plain' }),
    ]
    // the walk climbs parent → mid → root, two links up still closes a loop
    const targets = chainableSessions(sessions, PARENT)
    expect(targets.map((s) => s.sessionId)).toEqual([PLAIN])
  })

  it('keeps a failed chain target', () => {
    const sessions = [
      session({ sessionId: PARENT, title: 'parent' }),
      // the fold keeps the dead inbound link for the notice window, its scoped
      // failed flag is what marks it dead to the registry
      session({
        sessionId: '01FAILED00000000',
        title: 'failed',
        chainedOn: PARENT,
        chainedOnFailed: true,
        chainFailure: 'child exited',
      }),
    ]
    const targets = chainableSessions(sessions, PARENT)
    expect(targets.map((s) => s.sessionId)).toEqual(['01FAILED00000000'])
  })

  it('does not climb a failed link', () => {
    const sessions = [
      session({
        sessionId: PARENT,
        title: 'parent',
        chainedOn: '01UP0000000000',
        chainedOnFailed: true,
        chainFailure: 'child exited',
      }),
      session({ sessionId: '01UP0000000000', title: 'up' }),
      session({ sessionId: '01FREE0000000000', title: 'free' }),
    ]
    // the parent's own inbound is dead, so linking up closes nothing and the
    // dead link's other endpoint takes a delivery again
    const targets = chainableSessions(sessions, PARENT)
    expect(targets.map((s) => s.sessionId)).toEqual(['01UP0000000000', '01FREE0000000000'])
  })

  it('keeps a live inbound beside a failed outbound', () => {
    const sessions = [
      session({ sessionId: '01ROOT000000000', title: 'root' }),
      // the failure line names the outbound link only, both roles share it
      session({
        sessionId: PARENT,
        title: 'parent',
        chainedOn: '01ROOT000000000',
        deliveringTo: '01DEAD0000000000',
        chainFailure: 'child exited',
      }),
      session({ sessionId: PLAIN, title: 'plain' }),
    ]
    // from the root, the parent stays occupied by its live inbound; from a
    // plain row the same inbound keeps the parent off the list
    expect(chainableSessions(sessions, '01ROOT000000000').map((s) => s.sessionId)).toEqual([PLAIN])
    expect(chainableSessions(sessions, PLAIN).map((s) => s.sessionId)).toEqual(['01ROOT000000000'])
  })

  it('keeps a mid-chain target', () => {
    const sessions = [
      session({ sessionId: PARENT, title: 'parent' }),
      session({ sessionId: '01MIDDLE00000000', title: 'middle', deliveringTo: '01TAIL00000000' }),
      session({ sessionId: '01TAIL00000000', title: 'tail', chainedOn: '01MIDDLE00000000' }),
    ]
    // a session feeding another link takes a new delivery, its own tail does not
    const targets = chainableSessions(sessions, PARENT)
    expect(targets.map((s) => s.sessionId)).toEqual(['01MIDDLE00000000'])
  })
})
