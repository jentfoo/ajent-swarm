import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DraftSurfaces } from './DraftSurfaces'
import { request } from './api/client'
import { stubSwitchableLayout } from './test/matchMedia'
import { AuthProvider, useAuth } from './providers/auth'
import { SwarmProvider } from './providers/swarm'
import { WorkspaceProvider, useWorkspace } from './providers/workspace'
import { MockWebSocket } from './test/mockWebSocket'

// The editors ride the same gate the routes do: no editor stays mounted to
// type into or submit once the session ends, and the draft survives in the
// workspace provider so signing back in restores it. Each editor also keeps
// its typed state when the 48rem breakpoint swaps the chrome under it.

const PARENT = '01PARENTSESSION00000A'
const CHILD = '01CHILDSESSION00000B'

// The roster the editors prefill against: the parent holds a group, so the
// group editor opens straight onto its name field.
const roster = [
  {
    sessionId: PARENT,
    name: 'source',
    state: 'online',
    groupId: 'grp_1',
    groupName: 'the task',
  },
  { sessionId: CHILD, name: 'target', state: 'online' },
]
let rosterReads = 0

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
    rosterReads = 0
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
        if (path === '/api/sessions') {
          rosterReads += 1
          return Response.json(roster)
        }
        if (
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

  // rosterSettled waits out the listing read and flushes it into the swarm
  // provider, so a draft opened after it prefills from real rows.
  async function rosterSettled() {
    await waitFor(() => expect(rosterReads).toBeGreaterThan(0))
    await act(async () => {})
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

  // Each case types into an editor, crosses the 48rem breakpoint both ways
  // and expects the typed value to ride across the chrome swap.
  it('keeps chain edits across the breakpoint', async () => {
    const switchLayout = stubSwitchableLayout()
    renderSurfaces()
    await gateSettled()
    await rosterSettled()
    const user = userEvent.setup()
    await user.click(screen.getByTestId('open-chain'))

    const prompt = screen.getByLabelText(/Prompt for target/)
    await user.type(prompt, 'typed before the swap')

    // the phone chrome takes over, the typed prompt rides across
    act(() => switchLayout(true))
    expect(screen.getByRole('button', { name: '← Back' })).toBeInTheDocument()
    expect(screen.getByLabelText(/Prompt for target/)).toHaveValue('typed before the swap')

    act(() => switchLayout(false))
    expect(screen.getByLabelText(/Prompt for target/)).toHaveValue('typed before the swap')
  })

  it('keeps follow-up edits across the breakpoint', async () => {
    const switchLayout = stubSwitchableLayout()
    renderSurfaces()
    await gateSettled()
    await rosterSettled()
    const user = userEvent.setup()
    await user.click(screen.getByTestId('open-queue'))

    const start = screen.getByLabelText(/Session start prompt/)
    await user.type(start, 'typed before the swap')

    act(() => switchLayout(true))
    expect(screen.getByRole('button', { name: '← Back' })).toBeInTheDocument()
    expect(screen.getByLabelText(/Session start prompt/)).toHaveValue('typed before the swap')

    act(() => switchLayout(false))
    expect(screen.getByLabelText(/Session start prompt/)).toHaveValue('typed before the swap')
  })

  it('keeps the group name draft across the breakpoint', async () => {
    const switchLayout = stubSwitchableLayout()
    renderSurfaces()
    await gateSettled()
    await rosterSettled()
    const user = userEvent.setup()
    await user.click(screen.getByTestId('open-group'))

    const name = screen.getByLabelText('Name')
    await user.clear(name)
    await user.type(name, 'nightly sweep')

    // the sheet takes over before the name commits, the draft rides across
    act(() => switchLayout(true))
    expect(screen.getByRole('button', { name: 'Dismiss Session group' })).toBeInTheDocument()
    expect(screen.getByLabelText('Name')).toHaveValue('nightly sweep')

    act(() => switchLayout(false))
    expect(screen.getByLabelText('Name')).toHaveValue('nightly sweep')
  })
})
