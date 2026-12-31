import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AuthProvider, useAuth, signOutWait, anonReprobeMs } from './auth'
import { onCredentialEnd, request } from '../api/client'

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

  // stubAuth answers the pre-password gate and one bootstrap attempt. A
  // landed password, saved here or beaten by another tab's, ends the
  // bootstrap-required state so later probes read it as plain unauthorized.
  function stubAuth(bootstrapReply: () => Response) {
    let passwordSet = false
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request, init?: RequestInit) => {
        const path = String(url).replace(/^https?:\/\/[^/]+/, '')
        if (path === '/api/me') {
          return passwordSet
            ? Promise.resolve(Response.json({ error: 'unauthorized' }, { status: 401 }))
            : Promise.resolve(Response.json({ error: 'bootstrap_required' }, { status: 503 }))
        }
        if (path === '/api/auth/bootstrap' && init?.method === 'POST') {
          const res = bootstrapReply()
          if (res.status !== 400) passwordSet = true
          return Promise.resolve(res)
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

  // stubLoginFlow covers the sign-in sequence: the cookie only lives between
  // a login and a logout, and every authed route answers it, so the anon
  // re-probe sees the same credential verdict the dropped request did.
  // sessionsReply feeds any /api/sessions poll dispatched alongside the flow,
  // logoutReply answers the sign-out.
  function stubLoginFlow(
    sessionsReply: () => Promise<Response>,
    logoutReply?: (init?: RequestInit) => Response | Promise<Response>,
  ) {
    let cookieLive = false
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request, init?: RequestInit) => {
        const path = String(url).replace(/^https?:\/\/[^/]+/, '')
        if (path === '/api/sessions') {
          return sessionsReply().then((res) => {
            if (res.status === 401) cookieLive = false // the session died server-side
            return res
          })
        }
        if (path === '/api/me') {
          return cookieLive
            ? Promise.resolve(Response.json({ username: 'you' }))
            : Promise.resolve(Response.json({ error: 'unauthorized' }, { status: 401 }))
        }
        if (path === '/api/auth/login' && init?.method === 'POST') {
          cookieLive = true
          return Promise.resolve(new Response(null, { status: 204 }))
        }
        if (path === '/api/auth/logout' && init?.method === 'POST' && logoutReply) {
          // a refused revocation keeps the cookie, anything else ends it
          return Promise.resolve(logoutReply(init)).then((res) => {
            if (res.status !== 500) cookieLive = false
            return res
          })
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
    let ended = 0
    const off = onCredentialEnd(() => {
      ended += 1
    })
    await act(async () => {
      settleStale(Response.json({ error: 'unauthorized' }, { status: 401 }))
      await stale
    })
    off()
    expect(screen.getByTestId('status').textContent).toBe('authed')
    // a stale 401 names no verdict on the live credential, the stream stays
    expect(ended).toBe(0)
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

  it.each([
    ['network failure', () => Promise.reject(new TypeError('load failed'))],
    [
      'server failure',
      () => Promise.resolve(Response.json({ error: 'internal_error' }, { status: 500 })),
    ],
  ])('recovers after a transient probe failure (%s)', async (_name, fail) => {
    let meCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request) => {
        const path = String(url).replace(/^https?:\/\/[^/]+/, '')
        if (path === '/api/me') {
          meCalls++
          return meCalls === 1 ? fail() : Promise.resolve(Response.json({ username: 'you' }))
        }
        throw new Error(`unexpected fetch ${path}`)
      }),
    )
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    )

    // the failed first probe lands on the login screen like any other anon
    // answer, and the re-probe finds the service healthy again
    await statusIs('authed')
  })

  it('moves to bootstrap after a transient failure', async () => {
    let meCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request) => {
        const path = String(url).replace(/^https?:\/\/[^/]+/, '')
        if (path === '/api/me') {
          meCalls++
          return meCalls === 1
            ? Promise.resolve(Response.json({ error: 'internal_error' }, { status: 500 }))
            : Promise.resolve(Response.json({ error: 'bootstrap_required' }, { status: 503 }))
        }
        throw new Error(`unexpected fetch ${path}`)
      }),
    )
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    )

    // the re-probe re-reads the real gate state, a service reset while the
    // probe was failing still reaches the bootstrap screen
    await statusIs('bootstrap')
  })

  it('restores a parallel tab login on cadence', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let cookieLive = false
    let meCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request) => {
        const path = String(url).replace(/^https?:\/\/[^/]+/, '')
        if (path === '/api/me') {
          meCalls++
          return cookieLive
            ? Promise.resolve(Response.json({ username: 'you' }))
            : Promise.resolve(Response.json({ error: 'unauthorized' }, { status: 401 }))
        }
        throw new Error(`unexpected fetch ${path}`)
      }),
    )
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    )
    await statusIs('anon')

    // the shared cookie lands and the next cadence probe takes the gate back
    await act(async () => {
      cookieLive = true
      await vi.advanceTimersByTimeAsync(anonReprobeMs)
    })
    await statusIs('authed')

    // the interval retires with the anon state, no probes keep running
    const settled = meCalls
    await act(async () => {
      await vi.advanceTimersByTimeAsync(anonReprobeMs * 2)
    })
    expect(meCalls).toBe(settled)
  })

  it('reprobes when the tab returns', async () => {
    let cookieLive = false
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request) => {
        const path = String(url).replace(/^https?:\/\/[^/]+/, '')
        if (path === '/api/me') {
          return cookieLive
            ? Promise.resolve(Response.json({ username: 'you' }))
            : Promise.resolve(Response.json({ error: 'unauthorized' }, { status: 401 }))
        }
        throw new Error(`unexpected fetch ${path}`)
      }),
    )
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    )
    await statusIs('anon')

    // another tab signed in while this one was hidden, the visibility
    // re-check picks the cookie up the moment the tab returns
    await act(async () => {
      cookieLive = true
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await statusIs('authed')
  })

  it('survives a stale 401 after restore', async () => {
    let cookieLive = false
    let settleStale!: (reply: Response) => void
    const staleReply = new Promise<Response>((resolve) => {
      settleStale = resolve
    })
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request) => {
        const path = String(url).replace(/^https?:\/\/[^/]+/, '')
        if (path === '/api/me') {
          return cookieLive
            ? Promise.resolve(Response.json({ username: 'you' }))
            : Promise.resolve(Response.json({ error: 'unauthorized' }, { status: 401 }))
        }
        if (path === '/api/sessions') return staleReply
        throw new Error(`unexpected fetch ${path}`)
      }),
    )
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    )
    await statusIs('anon')
    // the poll leaves before the cookie exists, its 401 lands after restore
    const stale = request('/api/sessions').catch(() => undefined)
    await act(async () => {
      cookieLive = true
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await statusIs('authed')
    await act(async () => {
      settleStale(Response.json({ error: 'unauthorized' }, { status: 401 }))
      await stale
    })
    expect(screen.getByTestId('status').textContent).toBe('authed')
  })

  it('keeps one reprobe in flight', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let meCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request) => {
        const path = String(url).replace(/^https?:\/\/[^/]+/, '')
        if (path === '/api/me') {
          meCalls++
          // the first probe confirms anon, the next one hangs like a socket
          // stuck against a paused service
          return meCalls === 1
            ? Promise.resolve(Response.json({ error: 'unauthorized' }, { status: 401 }))
            : new Promise<Response>(() => {})
        }
        throw new Error(`unexpected fetch ${path}`)
      }),
    )
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    )
    await statusIs('anon')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(anonReprobeMs * 3)
    })
    // the hung probe holds the slot, the cadence does not pile up requests
    expect(meCalls).toBe(2)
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

  it('ends the stream credential when a sign-out lands', async () => {
    await mountSignedIn(() => new Response(null, { status: 204 }))
    let ended = 0
    const off = onCredentialEnd(() => {
      ended += 1
    })

    await userEvent.setup().click(screen.getByRole('button', { name: 'Logout' }))
    await statusIs('anon')
    off()
    expect(ended).toBe(1)
  })

  it('keeps the stream on a refused sign-out', async () => {
    await mountSignedIn(() => Response.json({ error: 'internal_error' }, { status: 500 }))
    let ended = 0
    const off = onCredentialEnd(() => {
      ended += 1
    })

    // the refusal keeps the session alive, its stream keeps riding it
    await userEvent.setup().click(screen.getByRole('button', { name: 'Logout' }))
    await waitFor(() => expect(screen.getByTestId('logout-error').textContent).not.toBe(''))
    expect(screen.getByTestId('status').textContent).toBe('authed')
    off()
    expect(ended).toBe(0)
  })

  it('ends the stream credential when a live session expires', async () => {
    stubLoginFlow(() => Promise.resolve(Response.json({ error: 'unauthorized' }, { status: 401 })))
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    )
    await statusIs('anon')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Login' }))
    await statusIs('authed')
    let ended = 0
    const off = onCredentialEnd(() => {
      ended += 1
    })

    // the 401 rode the current credential, the stream goes with the session
    await act(async () => {
      await request('/api/sessions').catch(() => undefined)
    })
    off()
    expect(ended).toBe(1)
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
