import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DraftSurfaces } from './DraftSurfaces'
import { request } from './api/client'
import { AuthProvider, useAuth } from './providers/auth'
import { SwarmProvider } from './providers/swarm'
import { WorkspaceProvider, useWorkspace } from './providers/workspace'
import { MockWebSocket } from './test/mockWebSocket'

// The editors ride the same gate the routes do: no editor stays mounted to
// type into or submit once the session ends, and the draft survives in the
// workspace provider so signing back in restores it.

const PARENT = '01PARENTSESSION00000A'
const CHILD = '01CHILDSESSION00000B'

const meReplies = {
  authed: () => Response.json({ username: 'you', via: 'cookie' }),
  anon: () => Response.json({ error: 'unauthorized' }, { status: 401 }),
  bootstrap: () => Response.json({ error: 'bootstrap_required' }, { status: 503 }),
}

// DraftProbe publishes the workspace setters so a test opens the drafts like
// the roster menus and drop gestures do.
function DraftProbe() {
  const { setChainDraft, setQueueDraft, setGroupDraft } = useWorkspace()
  return (
    <>
      <button
        data-testid="open-chain"
        onClick={() => setChainDraft({ parentId: PARENT, childId: CHILD })}
      />
      <button data-testid="open-queue" onClick={() => setQueueDraft({ parentId: PARENT })} />
      <button data-testid="open-group" onClick={() => setGroupDraft({ sessionId: PARENT })} />
    </>
  )
}

// AuthProbe reads the gate state and offers the sign-back-in path.
function AuthProbe() {
  const { status, login } = useAuth()
  return (
    <>
      <span data-testid="status">{status}</span>
      <button onClick={() => void login('you', 'hunter2').catch(() => {})}>Login</button>
    </>
  )
}

describe('DraftSurfaces', () => {
  // credential mirrors the service's credential state, the roster flag forces
  // the mid-edit 401 the gate must answer to.
  let credential: keyof typeof meReplies
  let rosterUnauthorized: boolean

  beforeEach(() => {
    credential = 'authed'
    rosterUnauthorized = false
    vi.stubGlobal('WebSocket', MockWebSocket)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const path = String(url)
          .replace(/^https?:\/\/[^/]+/, '')
          .split('?')[0]
        const method = init?.method ?? 'GET'
        // a refused roster means the session ended, later credential probes
        // must see the dead cookie too
        if (path === '/api/me') return meReplies[rosterUnauthorized ? 'anon' : credential]()
        if (path === '/api/auth/login' && method === 'POST') {
          credential = 'authed'
          rosterUnauthorized = false // the fresh cookie answers the roster again
          return new Response(null, { status: 204 })
        }
        if (path === '/api/sessions' && rosterUnauthorized) {
          return Response.json({ error: 'unauthorized', message: '' }, { status: 401 })
        }
        if (
          path === '/api/sessions' ||
          path === '/api/attention' ||
          path === '/api/chains' ||
          path === '/api/saved-sessions' ||
          path === '/api/models/options'
        ) {
          return Response.json([])
        }
        throw new Error(`unexpected fetch ${method} ${path}`)
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // The provider stack mirrors App.tsx, so the surfaces sit behind the real gate.
  function renderSurfaces() {
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <AuthProbe />
              <DraftProbe />
              <DraftSurfaces />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
  }

  // gateSettled waits out the mount me read before any interaction.
  async function gateSettled() {
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent(credential))
  }

  it('mounts every editor over its draft while authed', async () => {
    renderSurfaces()
    await gateSettled()
    const user = userEvent.setup()
    await user.click(screen.getByTestId('open-chain'))
    await user.click(screen.getByTestId('open-queue'))
    await user.click(screen.getByTestId('open-group'))

    expect(screen.getAllByRole('dialog')).toHaveLength(3)
  })

  it.each(['anon', 'bootstrap'] as const)('hides open editors while %s', async (state) => {
    credential = state
    renderSurfaces()
    await gateSettled()
    const user = userEvent.setup()
    await user.click(screen.getByTestId('open-chain'))
    await user.click(screen.getByTestId('open-queue'))
    await user.click(screen.getByTestId('open-group'))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('unmounts an open editor when a 401 ends the session', async () => {
    renderSurfaces()
    await gateSettled()
    const user = userEvent.setup()
    await user.click(screen.getByTestId('open-chain'))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()

    // the typed command proves the editor was live before the drop
    const command = screen.getByLabelText(/Pre-run command/)
    await user.type(command, 'git status')
    expect(command).toHaveValue('git status')

    await act(async () => {
      rosterUnauthorized = true
      await request('/api/sessions').catch(() => undefined)
    })

    await waitFor(() => {
      expect(screen.getByTestId('status')).toHaveTextContent('anon')
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(screen.queryByLabelText(/Pre-run command/)).not.toBeInTheDocument()
    })
  })

  it('restores the editor after signing back in', async () => {
    renderSurfaces()
    await gateSettled()
    const user = userEvent.setup()
    await user.click(screen.getByTestId('open-chain'))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()

    await act(async () => {
      rosterUnauthorized = true
      await request('/api/sessions').catch(() => undefined)
    })
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    await user.click(screen.getByRole('button', { name: 'Login' }))

    // the draft rode the workspace provider through the anon gap
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })
})
