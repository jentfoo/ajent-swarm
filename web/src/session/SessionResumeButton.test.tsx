import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'

import { SessionResumeButton } from './SessionResumeButton'
import { AuthProvider } from '../providers/auth'
import { SwarmProvider } from '../providers/swarm'
import { MockWebSocket } from '../test/mockWebSocket'

// SessionResumeButton relaunches an ended session: the returned SavedSession
// carries the fresh launch facts, a returned string refuses inline.

describe('SessionResumeButton', () => {
  let sockets: MockWebSocket[]
  let posts: { path: string; body: unknown }[]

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
        if (init?.method === 'POST')
          posts.push({ path, body: JSON.parse(String(init.body ?? '{}')) })
        if (path === '/api/me')
          return Promise.resolve(Response.json({ username: 'you', via: 'cookie' }))
        if (path === '/api/sessions') return Promise.resolve(Response.json([]))
        if (path === '/api/saved-sessions')
          return Promise.resolve(
            Response.json([
              {
                id: 'rec_1',
                workspace: '/home/you/project',
                prompt: 'hi',
                target: '01OLD0000000000000001',
                blocked: false,
              },
            ]),
          )
        return Promise.resolve(Response.json({}))
      }),
    )
  })

  afterEach(() => {
    sockets = []
    vi.unstubAllGlobals()
  })

  function renderButton(onBeforeResume?: () => Promise<string | undefined> | string | undefined) {
    return render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <SessionResumeButton
              sessionId="01OLD0000000000000001"
              workspace="/home/you/project"
              onBeforeResume={onBeforeResume}
            />
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
  }

  it('refuses inline when the callback returns a string', async () => {
    renderButton(() => 'This recording cannot resume.')
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0))
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /resume/i }))
    expect(await screen.findByText('This recording cannot resume.')).toBeInTheDocument()
    expect(posts).toHaveLength(0)
  })

  it('launches through the callback and lands the facts', async () => {
    const onBeforeResume = vi.fn(async () => undefined)
    renderButton(onBeforeResume)
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0))
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /resume/i }))
    await waitFor(() => expect(onBeforeResume).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(posts.some((p) => p.path === '/api/sessions')).toBe(true))
    // the resume target rides the route's session id
    const launch = posts.find((p) => p.path === '/api/sessions')
    expect(launch!.body).toMatchObject({ mode: 'resume', target: '01OLD0000000000000001' })
  })

  it('drops a second tap while the pre-flight hangs', async () => {
    const onBeforeResume = vi.fn(() => new Promise<string | undefined>(() => {}))
    renderButton(onBeforeResume)
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0))
    const user = userEvent.setup()
    const button = screen.getByRole('button', { name: /resume/i })
    await user.click(button)
    await user.click(button)
    await waitFor(() => expect(onBeforeResume).toHaveBeenCalledTimes(1))
    expect(button).toBeDisabled()
  })
})
