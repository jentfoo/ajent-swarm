import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GroupChip } from './GroupChip'
import { GroupDialog } from '../workspace/GroupDialog'
import { AuthProvider } from '../providers/auth'
import { SwarmProvider } from '../providers/swarm'
import { WorkspaceProvider } from '../providers/workspace'
import type { SessionStatus } from '../api/types'

// The chip is the named group's header entry point: it reads the session's
// listing row, stays absent for an unnamed group, and opens the shared editor
// on that session's draft.

const SELF = '01CHIPSESSION000001'

function listingRow(overrides: Partial<SessionStatus>): SessionStatus {
  return {
    sessionId: 'x',
    state: 'online',
    seatHeld: false,
    seatOurs: false,
    running: false,
    idle: true,
    queued: 0,
    openInteractions: 0,
    spawnedBy: 'swarm',
    ...overrides,
  }
}

describe('GroupChip', () => {
  let roster: SessionStatus[]

  beforeEach(() => {
    roster = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const path = String(url).split('?')[0]
        if (path === '/api/me') return Response.json({ username: 'you', via: 'cookie' })
        if (path === '/api/sessions') return Response.json(roster)
        if (path === '/api/attention' || path === '/api/chains') return Response.json([])
        throw new Error(`unexpected fetch ${path}`)
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // the dialog rides along so the chip's click is observed end to end
  function renderChip() {
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <GroupChip sessionId={SELF} />
              <GroupDialog />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
  }

  it('renders a named group in its hue and opens the editor', async () => {
    roster = [
      listingRow({ sessionId: SELF, groupId: 'grp_1', groupName: 'the task', groupColor: 3 }),
    ]
    renderChip()

    const chip = await screen.findByRole('button', { name: 'the task' })
    expect(chip).toHaveClass('group-chip')
    expect(chip.style.getPropertyValue('--group-color')).toBe('var(--group-3)')

    await userEvent.setup().click(chip)
    expect(await screen.findByRole('dialog', { name: 'Session group' })).toBeInTheDocument()
  })

  it('renders nothing for an unnamed group', async () => {
    roster = [listingRow({ sessionId: SELF, groupId: 'grp_1', groupColor: 3 })]
    renderChip()
    await act(async () => {}) // the roster lands before the chip reads it

    expect(document.querySelector('.group-chip')).not.toBeInTheDocument()
  })
})
