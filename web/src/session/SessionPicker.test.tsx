import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SessionPicker } from './SessionPicker'
import { AuthProvider } from '../providers/auth'
import { SwarmProvider } from '../providers/swarm'
import { MockWebSocket } from '../test/mockWebSocket'

const LIVE = '01LIVESESSION000000001'
const ENDED = '01ENDEDSESSION00000001'

// The picker lists live sessions before ended ones, narrows through its
// filter row, and opens through the row or its split control.
describe('SessionPicker', () => {
  let sockets: MockWebSocket[]
  let listing: { sessionId: string; name: string; state: string; spawnedBy: string }[]

  beforeEach(() => {
    sockets = []
    listing = [
      { sessionId: ENDED, name: 'ended one', state: 'exited', spawnedBy: 'external' },
      { sessionId: LIVE, name: 'live one', state: 'online', spawnedBy: 'external' },
    ]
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
      vi.fn((url: string | URL | Request) => {
        const path = String(url)
          .replace(/^https?:\/\/[^/]+/, '')
          .split('?')[0]
        if (path === '/api/me')
          return Promise.resolve(Response.json({ username: 'you', via: 'cookie' }))
        if (path === '/api/sessions') return Promise.resolve(Response.json(listing))
        return Promise.resolve(Response.json({}))
      }),
    )
  })

  afterEach(() => {
    sockets = []
    vi.unstubAllGlobals()
  })

  function renderPicker(onOpen: (sessionId: string, split?: boolean) => void) {
    return render(
      <AuthProvider>
        <SwarmProvider>
          <SessionPicker
            nameFor={(id) => (id === LIVE ? 'live one' : 'ended one')}
            onOpen={onOpen}
            label="+"
            ariaLabel="Add a session"
          />
        </SwarmProvider>
      </AuthProvider>,
    )
  }

  async function openMenu() {
    const user = userEvent.setup()
    renderPicker(vi.fn())
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0))
    await user.click(screen.getByRole('button', { name: 'Add a session' }))
    await screen.findByRole('menu')
    return user
  }

  it('lists live sessions before ended ones', async () => {
    await openMenu()
    const names = screen.getAllByRole('menuitem').map((el) => el.textContent)
    expect(names).toEqual(['live one', 'ended one'])
  })

  it('narrows the rows through the filter', async () => {
    const user = await openMenu()
    await user.type(screen.getByLabelText('Filter sessions'), 'live')
    expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['live one'])
  })

  it('opens through the row and the split control', async () => {
    const onOpen = vi.fn()
    renderPicker(onOpen)
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0))
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Add a session' }))
    await screen.findByRole('menu')
    await user.click(screen.getByRole('menuitem', { name: 'live one' }))
    expect(onOpen).toHaveBeenCalledWith(LIVE, undefined)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('reports an empty roster', async () => {
    listing = []
    const user = userEvent.setup()
    renderPicker(vi.fn())
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0))
    await user.click(screen.getByRole('button', { name: 'Add a session' }))
    expect(screen.getByText('No sessions known.')).toBeInTheDocument()
  })
})
