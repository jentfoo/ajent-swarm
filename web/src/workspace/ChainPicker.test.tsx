import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ChainTargets } from './ChainPicker'
import type { SessionStatus } from '../api/types'
import { AuthProvider } from '../providers/auth'
import { SwarmProvider } from '../providers/swarm'
import { WorkspaceProvider } from '../providers/workspace'
import { MockWebSocket } from '../test/mockWebSocket'

// The chain target picker lists every session a chain can deliver into. A
// one-shot takes no delivery, however reachable its stream looks.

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

describe('ChainTargets', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('leaves one-shots out of the chain targets', async () => {
    vi.stubGlobal('WebSocket', MockWebSocket)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        if (String(url).endsWith('/api/me')) return Response.json({ username: 'you' })
        if (String(url).endsWith('/api/sessions'))
          return Response.json([
            session({ sessionId: '01PARENT000000000', title: 'parent' }),
            session({ sessionId: '01PLAIN0000000000', title: 'plain session' }),
            session({ sessionId: '01CLIONESHOT00000', title: 'cli run', oneshot: true }),
          ])
        return Response.json([])
      }),
    )
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <ChainTargets parentId="01PARENT000000000" onPick={vi.fn()} />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )

    const list = await screen.findByRole('list', { name: 'Chain target sessions' })
    expect(within(list).getByRole('button', { name: /plain session/ })).toBeInTheDocument()
    // never itself, never a one-shot
    expect(within(list).queryByRole('button', { name: /parent/ })).not.toBeInTheDocument()
    expect(within(list).queryByRole('button', { name: /cli run/ })).not.toBeInTheDocument()
  })
})
