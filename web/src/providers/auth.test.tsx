import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AuthProvider, useAuth, signOutWait } from './auth'
import { request } from '../api/client'

// Probe drives the gate machine directly: the span mirrors the status, the
// buttons fire one bootstrap, login and logout attempt, and the logout line
// mirrors the provider's refused state.
function Probe() {
  const { status, bootstrap, login, logout, logoutError, loggingOut } = useAuth()
  return (
    <div>
      <span data-testid="status">{status}</span>
      <button onClick={() => void bootstrap('hunter2').catch(() => {})}>Bootstrap</button>
      <button onClick={() => void login('you', 'hunter2').catch(() => {})}>Login</button>
      <button disabled={loggingOut} onClick={() => void logout()}>
        Logout
      </button>
      <span data-testid="logout-error">{logoutError}</span>
    </div>
  )
}

describe('AuthProvider', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  function stubAuth(bootstrapReply: () => Response) {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request, init?: RequestInit) => {
        const path = String(url).replace(/^https?:\/\/[^/]+/, '')
        if (path === '/api/me') {
          // the pending-service answer, mirroring the gate middleware envelope
          return Promise.resolve(Response.json({ error: 'bootstrap_required' }, { status: 503 }))
        }
        if (path === '/api/auth/bootstrap' && init?.method === 'POST') {
          return Promise.resolve(bootstrapReply())
        }
        throw new Error(`unexpected fetch ${init?.method ?? 'GET'} ${path}`)
      }),
    )
  }

  // statusIs covers both the mount settle and post-submit transitions, since
  // the span exists from the first render and only its text changes.
  async function statusIs(expected: string) {
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe(expected))
  }

  // Renders against a service with no password yet and waits for the gate to
  // settle before any submit.
  async function mountAtBootstrap(bootstrapReply: () => Response) {
    stubAuth(bootstrapReply)
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    )
    await statusIs('bootstrap')
  }

  async function attemptBootstrap(bootstrapReply: () => Response) {
    await mountAtBootstrap(bootstrapReply)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Bootstrap' }))
  }

  it('drops to the login state when another tab bootstrapped first', async () => {
    await attemptBootstrap(() => Response.json({ error: 'already_bootstrapped' }, { status: 409 }))
    await statusIs('anon')
  })

  it('stays on the bootstrap screen for other failures', async () => {
    await attemptBootstrap(() => Response.json({ error: 'invalid_request' }, { status: 400 }))
    await statusIs('bootstrap')
  })

  it('clears the gate after a successful bootstrap', async () => {
    await attemptBootstrap(() => new Response(null, { status: 204 }))
    await statusIs('anon')
  })

  // stubLoginFlow covers the sign-in sequence: the mount me is anon, login
  // sets the cookie, the next me is authed. sessionsReply feeds any /api/
  // sessions poll dispatched alongside the flow, logoutReply answers the
  // sign-out.
  function stubLoginFlow(
    sessionsReply: () => Promise<Response>,
    logoutReply?: (init?: RequestInit) => Response | Promise<Response>,
  ) {
    let meCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request, init?: RequestInit) => {
        const path = String(url).replace(/^https?:\/\/[^/]+/, '')
        if (path === '/api/sessions') return sessionsReply()
        if (path === '/api/me') {
          meCalls++
          return meCalls === 1
            ? Promise.resolve(Response.json({ error: 'unauthorized' }, { status: 401 }))
            : Promise.resolve(Response.json({ username: 'you' }))
        }
        if (path === '/api/auth/login' && init?.method === 'POST') {
          return Promise.resolve(new Response(null, { status: 204 }))
        }
        if (path === '/api/auth/logout' && init?.method === 'POST' && logoutReply) {
          return Promise.resolve(logoutReply(init))
        }
        throw new Error(`unexpected fetch ${init?.method ?? 'GET'} ${path}`)
      }),
    )
  }

  it('stays authed when a pre-login poll resolves 401 late', async () => {
    let settleStale!: (reply: Response) => void
    const staleReply = new Promise<Response>((resolve) => {
      settleStale = resolve
    })
    stubLoginFlow(() => staleReply)
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    )
    await statusIs('anon')
    // the poll leaves before the cookie exists, its 401 lands after login
    const stale = request('/api/sessions').catch(() => undefined)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Login' }))
    await statusIs('authed')
    await act(async () => {
      settleStale(Response.json({ error: 'unauthorized' }, { status: 401 }))
      await stale
    })
    expect(screen.getByTestId('status').textContent).toBe('authed')
  })

  it('drops to anon when a post-login request resolves 401', async () => {
    stubLoginFlow(() => Promise.resolve(Response.json({ error: 'unauthorized' }, { status: 401 })))
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    )
    await statusIs('anon')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Login' }))
    await statusIs('authed')
    await act(async () => {
      await request('/api/sessions').catch(() => undefined)
    })
    await statusIs('anon')
  })

  const sessionsEmpty = () => Promise.resolve(Response.json([]))

  async function mountSignedIn(logoutReply: (init?: RequestInit) => Response | Promise<Response>) {
    stubLoginFlow(sessionsEmpty, logoutReply)
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    )
    await statusIs('anon')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Login' }))
    await statusIs('authed')
  }

  it('keeps the session on a refused sign-out until a retry lands', async () => {
    let refuse = true
    await mountSignedIn(() => {
      if (refuse) {
        refuse = false
        return Response.json({ error: 'internal_error' }, { status: 500 })
      }
      return new Response(null, { status: 204 })
    })
    const user = userEvent.setup()

    await user.click(screen.getByRole('button', { name: 'Logout' }))

    // the server session outlived the attempt, so the device keeps it too and
    // the refusal reads beside the action instead of vanishing into anon
    await waitFor(() => expect(screen.getByTestId('logout-error').textContent).not.toBe(''))
    expect(screen.getByTestId('status').textContent).toBe('authed')
    expect(screen.getByTestId('logout-error').textContent).toBe(
      'The service hit an internal error.',
    )

    await user.click(screen.getByRole('button', { name: 'Logout' }))

    await statusIs('anon')
    expect(screen.getByTestId('logout-error').textContent).toBe('')
  })

  it('forgets a refused sign-out once the session ends', async () => {
    await mountSignedIn(() => Response.json({ error: 'unauthorized' }, { status: 401 }))

    await userEvent.setup().click(screen.getByRole('button', { name: 'Logout' }))

    // the cookie was already dead: the 401 drops to anon and names why, the
    // next sign-in starts clean instead of repeating the old refusal
    await statusIs('anon')
    await waitFor(() => expect(screen.getByTestId('logout-error').textContent).not.toBe(''))
    await userEvent.setup().click(screen.getByRole('button', { name: 'Login' }))
    await statusIs('authed')
    expect(screen.getByTestId('logout-error').textContent).toBe('')
  })

  it('releases a hung sign-out once the wait passes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await mountSignedIn(
      (init) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError')),
          )
        }),
    )

    // the request never answers on its own: the bounded wait aborts it, the
    // button reopens and the line says the session is still live
    fireEvent.click(screen.getByRole('button', { name: 'Logout' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Logout' })).toBeDisabled())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(signOutWait)
    })
    await waitFor(() =>
      expect(screen.getByTestId('logout-error').textContent).toBe('Sign out timed out. Try again.'),
    )
    expect(screen.getByRole('button', { name: 'Logout' })).toBeEnabled()
    expect(screen.getByTestId('status').textContent).toBe('authed')
  })
})
