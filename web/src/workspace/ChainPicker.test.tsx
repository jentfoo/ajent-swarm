import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ChainTargets, chainableSessions } from './ChainPicker'
import type { SessionStatus } from '../api/types'
import { AuthProvider } from '../providers/auth'
import { SwarmProvider } from '../providers/swarm'
import { WorkspaceProvider } from '../providers/workspace'
import { MockWebSocket } from '../test/mockWebSocket'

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
      session({ sessionId: '01FAILED00000000', title: 'failed', chainFailure: 'child exited' }),
    ]
    // a landed chain drops its fold, the session takes a delivery again
    const targets = chainableSessions(sessions, PARENT)
    expect(targets.map((s) => s.sessionId)).toEqual(['01FAILED00000000'])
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

describe('ChainTargets', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function stubSessions(rows: SessionStatus[]) {
    vi.stubGlobal('WebSocket', MockWebSocket)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        if (String(url).endsWith('/api/me')) return Response.json({ username: 'you' })
        if (String(url).endsWith('/api/sessions')) return Response.json(rows)
        return Response.json([])
      }),
    )
  }

  function renderTargets() {
    return render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <ChainTargets parentId={PARENT} onPick={vi.fn()} />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
  }

  it('leaves one-shots out of the chain targets', async () => {
    stubSessions([
      session({ sessionId: PARENT, title: 'parent' }),
      session({ sessionId: PLAIN, title: 'plain session' }),
      session({ sessionId: '01CLIONESHOT00000', title: 'cli run', oneshot: true }),
    ])
    renderTargets()

    const list = await screen.findByRole('list', { name: 'Chain target sessions' })
    expect(within(list).getByRole('button', { name: /plain session/ })).toBeInTheDocument()
    // never itself, never a one-shot
    expect(within(list).queryByRole('button', { name: /parent/ })).not.toBeInTheDocument()
    expect(within(list).queryByRole('button', { name: /cli run/ })).not.toBeInTheDocument()
  })

  it('leaves refused targets out of the list', async () => {
    stubSessions([
      session({ sessionId: PARENT, title: 'parent' }),
      session({ sessionId: PLAIN, title: 'plain session' }),
      session({ sessionId: '01CHAINED00000000', title: 'chained session', chainedOn: '01UP' }),
    ])
    renderTargets()

    const list = await screen.findByRole('list', { name: 'Chain target sessions' })
    expect(within(list).getByRole('button', { name: /plain session/ })).toBeInTheDocument()
    expect(within(list).queryByRole('button', { name: /chained session/ })).not.toBeInTheDocument()
  })

  it('names a fully chained picker', async () => {
    stubSessions([
      session({ sessionId: PARENT, title: 'parent', chainedOn: '01ROOT000000000' }),
      session({ sessionId: '01ROOT000000000', title: 'root' }),
    ])
    renderTargets()

    // the only candidate would close a loop, so nothing remains to offer
    expect(
      await screen.findByText('Every other live session is already chained or would close a loop.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Chain target sessions' })).not.toBeInTheDocument()
  })
})
