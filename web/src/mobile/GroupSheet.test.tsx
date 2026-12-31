import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DraftSurfaces } from '../DraftSurfaces'
import { stubPhoneLayout } from '../test/matchMedia'
import { AuthProvider } from '../providers/auth'
import { SwarmProvider } from '../providers/swarm'
import { WorkspaceProvider, useWorkspace } from '../providers/workspace'
import type { SessionStatus } from '../api/types'

// The sheet is the phone chrome over the shared group body: one draft state
// drives it, an ungrouped session lands on the picker and a grouped one on the
// editor, exactly as the desktop modal renders them.

const SELF = '01SELFSESSION000000A'
const PEER = '01PEERSESSION00000B'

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

function listing(): SessionStatus[] {
  return [
    listingRow({
      sessionId: SELF,
      title: 'self',
      groupId: 'grp_1',
      groupName: 'the task',
      groupColor: 2,
    }),
    listingRow({ sessionId: PEER, title: 'peer' }),
  ]
}

describe('GroupSheet', () => {
  const bodies: { method: string; path: string; body?: string }[] = []
  let roster: SessionStatus[]

  beforeEach(() => {
    bodies.length = 0
    roster = listing()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const path = String(url)
          .replace(/^https?:\/\/[^/]+/, '')
          .split('?')[0]
        const method = init?.method ?? 'GET'
        if (method !== 'GET')
          bodies.push({ method, path, body: init?.body ? String(init.body) : undefined })
        if (path === '/api/me') return Response.json({ username: 'you', via: 'cookie' })
        if (path === '/api/sessions') return Response.json(roster)
        if (path === '/api/attention' || path === '/api/chains') return Response.json([])
        throw new Error(`unexpected fetch ${method} ${path}`)
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // DraftProbe publishes the workspace setter so a test opens the sheet like
  // every mobile entry point does.
  function DraftProbe({ sessionId }: { sessionId: string }) {
    const { setGroupDraft } = useWorkspace()
    return <button data-testid="open-draft" onClick={() => setGroupDraft({ sessionId })} />
  }

  function renderSheet() {
    // the sheet is the phone shell, so the shared 48rem breakpoint must match
    stubPhoneLayout()
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <DraftProbe sessionId={SELF} />
              <DraftSurfaces />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
  }

  async function open() {
    await act(async () => {}) // the roster lands before the sheet reads it
    const user = userEvent.setup()
    await user.click(screen.getByTestId('open-draft'))
    expect(await screen.findByRole('dialog', { name: 'Session group' })).toBeInTheDocument()
    return user
  }

  it('renders the grouped editor over its group facts', async () => {
    renderSheet()
    const user = await open()

    // the same body the desktop modal mounts, draft state driving it
    expect(screen.getByLabelText('Name')).toHaveValue('the task')
    expect(screen.getByText('Members (1)')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Color 2' })).toBeChecked()

    stubPatchReply('/api/groups/grp_1')
    await user.click(screen.getByRole('button', { name: 'Dissolve group' }))
    await user.click(await screen.findByRole('button', { name: 'Dissolve?' }))

    await waitFor(() => {
      expect(bodies).toEqual([{ method: 'DELETE', path: '/api/groups/grp_1' }])
    })
  })

  it('renders the picker for an ungrouped session and joins through it', async () => {
    // no group on the session's own row, so the editor has nothing to manage
    roster[0] = { ...roster[0]!, groupId: undefined, groupName: undefined, groupColor: undefined }
    renderSheet()
    const user = await open()

    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument()
    expect(screen.getByText(/Pick a session to group with self/)).toBeInTheDocument()

    stubPatchReply(`/api/sessions/${SELF}/group`)
    await user.click(screen.getByRole('button', { name: 'peer · no group' }))

    // the opening session anchors: ungrouped, it joins the picked session's
    // group the same way the picked session anchoring would
    await waitFor(() => {
      expect(bodies).toEqual([
        { method: 'POST', path: `/api/sessions/${SELF}/group`, body: `{"otherId":"${PEER}"}` },
      ])
    })
  })

  // stubPatchReply answers one mutating call, recording it like the base mock
  // does.
  function stubPatchReply(path: string) {
    const inner = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const clean = String(url)
        .replace(/^https?:\/\/[^/]+/, '')
        .split('?')[0]
      const method = init?.method ?? 'GET'
      if (clean === path && method !== 'GET') {
        bodies.push({ method, path: clean, body: init?.body ? String(init.body) : undefined })
        return Response.json({ id: 'grp_x', color: 1, members: [SELF] })
      }
      return inner(url, init)
    })
  }
})
