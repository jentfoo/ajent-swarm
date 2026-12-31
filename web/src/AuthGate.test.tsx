import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactElement } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import AuthGate from './AuthGate'
import { AuthProvider } from './providers/auth'
import { SwarmProvider } from './providers/swarm'
import { WorkspaceProvider } from './providers/workspace'
import { MockWebSocket } from './test/mockWebSocket'
import { stubPhoneLayout } from './test/matchMedia'

// LocationProbe prints where the router landed, so tests can read both halves
// of the login redirect contract: the /login URL and the state riding with it.
function LocationProbe(): ReactElement {
  const location = useLocation()
  return (
    <div>
      <span data-testid="url">{location.pathname}</span>
      <span data-testid="search">{location.search}</span>
      <span data-testid="state">{JSON.stringify(location.state ?? null)}</span>
    </div>
  )
}

describe('AuthGate', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // fetchImpl answers every call a scenario needs. The provider stack mirrors
  // App.tsx, so AuthGate stays the only routed element, /login included.
  function renderGate(
    initialEntry: string | { pathname: string; state?: unknown },
    fetchImpl: typeof fetch,
  ) {
    vi.stubGlobal('WebSocket', MockWebSocket)
    vi.stubGlobal('fetch', vi.fn(fetchImpl))
    return render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <>
                <AuthGate />
                <LocationProbe />
              </>
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
  }

  function renderSignedIn(initialEntry: string | { pathname: string; state?: unknown }) {
    return renderGate(initialEntry, (url) => {
      const path = String(url)
      if (path === '/api/me') {
        return Promise.resolve(Response.json({ username: 'you', via: 'cookie' }))
      }
      if (path === '/api/sessions' || path === '/api/attention') {
        return Promise.resolve(Response.json([]))
      }
      // the mobile launcher's launch facts
      if (path === '/api/models/options' || path === '/api/saved-sessions') {
        return Promise.resolve(Response.json([]))
      }
      // the single-session view's snapshot for a deep-linked session
      const snapshot = /\/api\/sessions\/([^/]+)\/snapshot/.exec(path)
      if (snapshot) {
        return Promise.resolve(
          Response.json({
            session: { id: decodeURIComponent(snapshot[1]!) },
            head: '',
            model: { key: '', short: '', window: 0, caps: {} },
            permission: 'auto',
            running: false,
            idle: true,
          }),
        )
      }
      return Promise.reject(new Error(`unexpected fetch ${path}`))
    })
  }

  it.each([
    ['tile selection', '/tile?open=a,b'],
    ['session deep link', '/s/01ABC?tab=files'],
  ])('keeps path and query when an expired session redirects (%s)', async (_name, start) => {
    renderGate(start, () =>
      Promise.resolve(Response.json({ error: 'unauthorized' }, { status: 401 })),
    )

    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent('/login'))
    expect(screen.getByTestId('search').textContent).toBe('')
    expect(screen.getByTestId('state').textContent).toBe(JSON.stringify({ from: start }))
  })

  it.each([
    ['workspace root', '/?new=1&keep=yes'],
    ['mode deep link', '/tile?new=1&keep=yes'],
  ])('hands the new-session shortcut to the launcher (%s)', async (_name, start) => {
    renderSignedIn(start)

    // the real route table lands on Sessions, whose launch panel opens and
    // spends the param, while every other query param rides along untouched
    expect(await screen.findByLabelText('Working directory')).toBeVisible()
    await waitFor(() => expect(screen.getByTestId('search').textContent).toBe('?keep=yes'))
    expect(screen.getByTestId('url')).toHaveTextContent('/sessions')
    // the handoff replaces the workspace outright, no inert frame renders first
    expect(screen.queryByLabelText('Focus queue')).not.toBeInTheDocument()
    expect(screen.queryByText('No panes open.')).not.toBeInTheDocument()
  })

  it('hands the shortcut to the mobile launcher from a desktop deep link', async () => {
    stubPhoneLayout()
    renderSignedIn('/sessions?new=1&keep=yes')

    // a phone has no sessions grid, so the same handoff lands on its launcher
    expect(await screen.findByLabelText('Working directory')).toBeVisible()
    await waitFor(() => expect(screen.getByTestId('search').textContent).toBe('?keep=yes'))
    expect(screen.getByTestId('url')).toHaveTextContent(/^\/$/)
  })

  it.each([
    ['focused mode target', '/focused?session=01ABC', '/s/01ABC'],
    ['tile mode list', '/tile?open=01A,01B', '/s/01A'],
    ['tile mode bare', '/tile', '/'],
  ])('lands a desktop workspace deep link on its session (%s)', async (_name, start, landing) => {
    stubPhoneLayout()
    renderSignedIn(start)

    // the workspace modes collapse into the phone's own session view, the
    // targeted session riding along; nothing targeted collapses home
    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent(landing))
  })

  it('leads a first-run visit to /login into bootstrap', async () => {
    renderGate('/login', () =>
      Promise.resolve(Response.json({ error: 'bootstrap_required' }, { status: 503 })),
    )

    expect(await screen.findByLabelText('New password')).toBeVisible()
    expect(screen.queryByLabelText('Username')).not.toBeInTheDocument()
    expect(document.title).toBe('Set password · ajent-swarm')
  })

  it('sets the first password from /login without changing routes', async () => {
    let bootstrapped = false
    let authed = false
    renderGate('/login', (url, init) => {
      const path = String(url)
      if (path === '/api/auth/bootstrap' && init?.method === 'POST') {
        bootstrapped = true
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      if (path === '/api/auth/login' && init?.method === 'POST') {
        authed = true
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      if (path === '/api/me') {
        if (authed) {
          return Promise.resolve(Response.json({ username: 'you', via: 'cookie' }))
        }
        if (bootstrapped) {
          return Promise.resolve(Response.json({ error: 'unauthorized' }, { status: 401 }))
        }
        return Promise.resolve(Response.json({ error: 'bootstrap_required' }, { status: 503 }))
      }
      if (path === '/api/sessions' || path === '/api/attention') {
        return Promise.resolve(Response.json([]))
      }
      return Promise.reject(new Error(`unexpected fetch ${init?.method ?? 'GET'} ${path}`))
    })
    const user = userEvent.setup()

    // saving the password drops the gate to the login form on the same route
    await screen.findByLabelText('New password')
    await user.type(screen.getByLabelText('New password'), 'hunter2')
    await user.type(screen.getByLabelText('Confirm password'), 'hunter2')
    await user.click(screen.getByRole('button', { name: 'Save password' }))

    expect(await screen.findByLabelText('Username')).toBeVisible()
    expect(screen.getByTestId('url')).toHaveTextContent('/login')

    await user.type(screen.getByLabelText('Username'), 'you')
    await user.type(screen.getByLabelText('Password'), 'hunter2')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))

    // signing in lands home like any other first login
    expect(await screen.findByRole('link', { name: 'Sessions' })).toBeVisible()
    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent(/^\/$/))
  })

  it('replaces the shell with the recovery screen while a recovery blocks', async () => {
    // the auth probe names the recovery state on the same fetch that resolves
    // the principal, so the gate never flashes the shell first
    renderGate('/deep/link', (url) => {
      const path = String(url)
      if (path === '/api/me') {
        return Promise.resolve(
          Response.json({ username: 'you', via: 'cookie', recovery: 'pending' }),
        )
      }
      if (path === '/api/sessions' || path === '/api/attention') {
        return Promise.resolve(Response.json([]))
      }
      if (path === '/api/recovery') {
        return Promise.resolve(
          Response.json({
            state: 'pending',
            entries: [
              {
                sessionId: '01LOST0000000000001',
                childId: 1,
                workspace: '/repo',
                resumable: true,
                status: 'lost',
              },
            ],
            chains: [],
            peers: [],
          }),
        )
      }
      return Promise.reject(new Error(`unexpected fetch ${path}`))
    })

    expect(await screen.findByRole('heading', { name: 'Rebuild sessions' })).toBeVisible()
    expect(await screen.findByRole('button', { name: 'Resume selected (1)' })).toBeEnabled()
    expect(document.title).toBe('Rebuild sessions · ajent-swarm')
  })

  it.each([
    ['no saved target', undefined, '/'],
    ['saved target', { from: '/tile?open=a,b' }, '/tile?open=a,b'],
    ['unsafe saved target', { from: '//evil.example/tile' }, '/'],
  ])('sends a signed-in /login visit onward (%s)', async (_name, state, expected) => {
    renderSignedIn({ pathname: '/login', state })

    // the gate only hosts the login form while anon, so a signed-in visitor
    // skips the form for the saved target or home
    expect(await screen.findByRole('link', { name: 'Sessions' })).toBeVisible()
    expect(screen.getByTestId('url')).toHaveTextContent(expected.split('?')[0])
    expect(screen.getByTestId('search').textContent).toBe(
      expected.includes('?') ? expected.slice(expected.indexOf('?')) : '',
    )
    expect(screen.queryByLabelText('Username')).not.toBeInTheDocument()
  })

  it('mounts the workspace behind a trailing slash', async () => {
    renderSignedIn('/tile/')

    // the tile route mounts through the trailing slash instead of the
    // catch-all redirect home, and the shell's Workspace link lights with it
    expect(await screen.findByText('No panes open.')).toBeVisible()
    expect(screen.getByTestId('url')).toHaveTextContent('/tile/')
    expect(screen.getByRole('link', { name: 'Workspace' })).toHaveAttribute('aria-current', 'page')
  })
})
