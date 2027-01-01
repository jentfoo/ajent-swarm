import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SessionStopButton } from './SessionStopButton'
import { AuthProvider } from '../providers/auth'
import { SwarmProvider } from '../providers/swarm'
import { MockWebSocket } from '../test/mockWebSocket'

describe('SessionStopButton', () => {
  let sockets: MockWebSocket[]
  let posts: string[]

  beforeEach(() => {
    sockets = []
    posts = []
    vi.stubGlobal(
      'WebSocket',
      class extends MockWebSocket {
        constructor(url: string) {
          super(url)
          sockets.push(this)
        }
      },
    )
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request, init?: RequestInit) => {
        const path = String(url)
          .replace(/^https?:\/\/[^/]+/, '')
          .split('?')[0]
        if (init?.method === 'POST') posts.push(path)
        if (path === '/api/me')
          return Promise.resolve(Response.json({ username: 'you', via: 'cookie' }))
        if (path === '/api/sessions') return Promise.resolve(Response.json([]))
        return Promise.resolve(Response.json({}))
      }),
    )
  })

  afterEach(() => {
    sockets = []
    vi.unstubAllGlobals()
  })

  function renderButton() {
    return render(
      <AuthProvider>
        <SwarmProvider>
          <SessionStopButton sessionId="01A" pid={7} />
        </SwarmProvider>
      </AuthProvider>,
    )
  }

  it('stops the named instance on the second click', async () => {
    renderButton()
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0))
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Stop' }))
    await user.click(screen.getByRole('button', { name: 'Stop?' }))
    await waitFor(() => expect(posts).toContain('/api/sessions/01A/stop'))
  })

  it('stands down while a stop is in flight', async () => {
    let release: (() => void) | null = null
    vi.mocked(fetch).mockImplementation((url: string | URL | Request, init?: RequestInit) => {
      const path = String(url)
        .replace(/^https?:\/\/[^/]+/, '')
        .split('?')[0]
      if (init?.method === 'POST') {
        return new Promise<Response>((resolve) => {
          release = () => resolve(Response.json({}))
        })
      }
      if (path === '/api/sessions') return Promise.resolve(Response.json([]))
      return Promise.resolve(Response.json({}))
    })
    renderButton()
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0))
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Stop' }))
    await user.click(screen.getByRole('button', { name: 'Stop?' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled())
    act(() => release!())
  })

  it('renames the in-flight label', async () => {
    let release: (() => void) | null = null
    vi.mocked(fetch).mockImplementation((url: string | URL | Request, init?: RequestInit) => {
      const path = String(url)
        .replace(/^https?:\/\/[^/]+/, '')
        .split('?')[0]
      if (init?.method === 'POST') {
        return new Promise<Response>((resolve) => {
          release = () => resolve(Response.json({}))
        })
      }
      if (path === '/api/sessions') return Promise.resolve(Response.json([]))
      return Promise.resolve(Response.json({}))
    })
    render(
      <AuthProvider>
        <SwarmProvider>
          <SessionStopButton sessionId="01A" pid={7} busyLabel="Stopping…" />
        </SwarmProvider>
      </AuthProvider>,
    )
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0))
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Stop' }))
    await user.click(screen.getByRole('button', { name: 'Stop?' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Stopping…' })).toBeDisabled())
    act(() => release!())
  })
})
