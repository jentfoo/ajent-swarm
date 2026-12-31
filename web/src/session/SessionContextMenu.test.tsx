import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SessionContextMenu, useSessionMenu } from './SessionContextMenu'
import { DraftSurfaces } from '../DraftSurfaces'
import { AuthProvider } from '../providers/auth'
import { SwarmProvider, useSwarm } from '../providers/swarm'
import { WorkspaceProvider } from '../providers/workspace'

// The right-click menu's contract: opening pins the menu to the pointer and
// its queue entry lands the follow-up draft on the shared queue dialog while
// the session runs, standing down once it ends. Held touches open the same
// menu through a press point, and the optional settings, rename and chain
// entries report back for surfaces without inline controls. The armed stop
// refreshes the listing once it lands and keeps a refusal inline; a surface
// that carries its own stop button drops the entry with stop={false}.

const SESSION = '01TARGETSESSION0000C'

// MenuProbe carries a session row whose context menu a test opens like a
// right-click on a tab, rail row or card does.
function MenuProbe({
  onChain,
  onRename,
  onSettings,
  stop = true,
}: {
  onChain?: () => void
  onRename?: () => void
  onSettings?: () => void
  stop?: boolean
}) {
  const { menu, openSessionMenu, closeSessionMenu } = useSessionMenu()
  return (
    <>
      <div data-testid="row" onContextMenu={(ev) => openSessionMenu(ev, SESSION)} />
      <SessionContextMenu
        menu={menu}
        onClose={closeSessionMenu}
        onRename={onRename}
        onChain={onChain}
        onSettings={onSettings}
        stop={stop}
      />
    </>
  )
}

// HoldProbe opens the same menu at a bare press point, the way a held touch
// does, carrying the optional rename entry.
function HoldProbe({ onRename }: { onRename: () => void }) {
  const { menu, openSessionMenuAt, closeSessionMenu } = useSessionMenu()
  return (
    <>
      <div data-testid="row" onPointerDown={() => openSessionMenuAt(30, 40, SESSION)} />
      <SessionContextMenu menu={menu} onClose={closeSessionMenu} onRename={onRename} />
    </>
  )
}

// BulkProbe opens the menu over a whole selection, the way a right-click on a
// selected sessions-grid card does, and renders the roster so tests can wait
// for the listing that the bulk actions read.
function BulkProbe({ sessionIds }: { sessionIds: string[] }) {
  const { menu, openSessionMenu, closeSessionMenu } = useSessionMenu()
  const { sessions } = useSwarm()
  return (
    <>
      <div data-testid="roster">
        {sessions.map((s) => (
          <span key={s.sessionId}>{s.sessionId}</span>
        ))}
      </div>
      <div
        data-testid="row"
        onContextMenu={(ev) => openSessionMenu(ev, sessionIds[0], sessionIds)}
      />
      <SessionContextMenu menu={menu} onClose={closeSessionMenu} />
    </>
  )
}

describe('SessionContextMenu', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function stubFetch() {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const path = String(url).split('?')[0]
        const method = init?.method ?? 'GET'
        if (path === '/api/me') return Response.json({ username: 'you', via: 'cookie' })
        if (path === '/api/sessions' && method === 'GET')
          return Response.json([{ sessionId: SESSION, name: 'target', state: 'online' }])
        if (path === `/api/sessions/${SESSION}/stop` && method === 'POST')
          return new Response(null, { status: 204 })
        if (path === '/api/attention') return Response.json([])
        if (path === '/api/saved-sessions') return Response.json([])
        if (path === '/api/models/options') return Response.json([])
        throw new Error(`unexpected fetch ${method} ${path}`)
      }),
    )
  }

  it('queues a follow-up through the pointer menu', async () => {
    stubFetch()
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <MenuProbe />
              <DraftSurfaces />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )

    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 30, clientY: 40 })

    const item = screen.getByRole('menuitem', { name: 'Chain new session…' })
    await user.click(item)

    // the entry lands the queue draft, the shared dialog takes over
    const dialog = await screen.findByRole('dialog', {
      name: 'Chain new session after target',
    })
    expect(dialog).toBeInTheDocument()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('names the menu for assistive tech', async () => {
    stubFetch()
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <MenuProbe />
              <DraftSurfaces />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )

    fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 30, clientY: 40 })
    // a popup never inherits its trigger's name, the menu carries its own
    expect(await screen.findByRole('menu', { name: 'Session actions' })).toBeInTheDocument()

    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('closes on an outside press without opening the draft', async () => {
    stubFetch()
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <MenuProbe />
              <DraftSurfaces />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )

    fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 30, clientY: 40 })
    expect(screen.getByRole('menu')).toBeInTheDocument()

    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('stops through the armed two-step entry', async () => {
    const stops: string[] = []
    let listingGets = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const path = String(url).split('?')[0]
        const method = init?.method ?? 'GET'
        if (path === '/api/me') return Response.json({ username: 'you', via: 'cookie' })
        if (path === '/api/sessions' && method === 'GET') {
          listingGets += 1
          return Response.json([{ sessionId: SESSION, name: 'target', state: 'online' }])
        }
        if (path === `/api/sessions/${SESSION}/stop` && method === 'POST') {
          stops.push(path)
          return new Response(null, { status: 204 })
        }
        return Response.json([])
      }),
    )
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <MenuProbe />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )

    fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 30, clientY: 40 })

    // the first click only arms, no request yet
    await user.click(screen.getByRole('menuitem', { name: 'Stop session' }))
    expect(stops).toHaveLength(0)
    expect(screen.getByRole('menuitem', { name: 'Stop?' })).toBeInTheDocument()

    // the second click confirms: the endpoint fires, the menu closes
    await user.click(screen.getByRole('menuitem', { name: 'Stop?' }))
    await waitFor(() => {
      expect(stops).toHaveLength(1)
    })
    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull()
    })
    // rows re-badge now, not on the next poll
    expect(listingGets).toBeGreaterThan(0)
  })

  it('keeps a refused stop inline with the menu open', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const path = String(url).split('?')[0]
        const method = init?.method ?? 'GET'
        if (path === '/api/me') return Response.json({ username: 'you', via: 'cookie' })
        if (path === '/api/sessions' && method === 'GET')
          return Response.json([{ sessionId: SESSION, name: 'target', state: 'online' }])
        if (path === `/api/sessions/${SESSION}/stop` && method === 'POST')
          return Response.json(
            { error: 'unavailable', message: 'session is shutting down' },
            { status: 409 },
          )
        return Response.json([])
      }),
    )
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <MenuProbe />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )

    fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 30, clientY: 40 })
    await user.click(screen.getByRole('menuitem', { name: 'Stop session' }))
    await user.click(screen.getByRole('menuitem', { name: 'Stop?' }))

    // the refusal names itself inside the still-open menu, the entry re-arms
    expect(await screen.findByText('session is shutting down')).toHaveClass('error-text')
    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Stop session' })).toBeEnabled()
  })

  it('drops the stop entry when the surface keeps its own', async () => {
    stubFetch()
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <MenuProbe stop={false} />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )

    fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 30, clientY: 40 })
    // the mobile rows carry their own armed stop, the menu keeps the rest
    const menu = await screen.findByRole('menu')
    expect(within(menu).queryByRole('menuitem', { name: 'Stop session' })).toBeNull()
    expect(within(menu).getByRole('menuitem', { name: 'Chain new session…' }))
  })

  it('opens agent settings from its entry and closes', async () => {
    stubFetch()
    const onSettings = vi.fn()
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <MenuProbe onRename={vi.fn()} onSettings={onSettings} />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )

    fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 30, clientY: 40 })
    const items = screen.getAllByRole('menuitem').map((el) => el.textContent)
    // the entry sits before group and rename, the row's own inline order
    expect(items.indexOf('Agent settings…')).toBe(items.indexOf('Group…') - 1)
    expect(items.indexOf('Group…')).toBe(items.indexOf('Rename…') - 1)
    await user.click(screen.getByRole('menuitem', { name: 'Agent settings…' }))

    // the entry reports back and the menu closes behind it
    expect(onSettings).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('offers chain after through the menu while running', async () => {
    stubFetch()
    const onChain = vi.fn()
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <MenuProbe onChain={onChain} />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )

    fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 30, clientY: 40 })

    await user.click(screen.getByRole('menuitem', { name: 'Chain after…' }))

    // the entry reports back and the menu closes behind it
    expect(onChain).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('hides queue, chain and stop for an ended session', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const path = String(url).split('?')[0]
        if (path === '/api/me') return Response.json({ username: 'you', via: 'cookie' })
        if (path === '/api/sessions')
          return Response.json([{ sessionId: SESSION, name: 'target', state: 'exited' }])
        return Response.json([])
      }),
    )
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <MenuProbe onChain={vi.fn()} />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )

    fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 30, clientY: 40 })
    expect(await screen.findByRole('menu')).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Chain new session…' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Chain after…' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Stop session' })).toBeNull()
  })

  it('drops chain and settings entries for a one-shot run', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const path = String(url).split('?')[0]
        if (path === '/api/me') return Response.json({ username: 'you', via: 'cookie' })
        if (path === '/api/sessions')
          return Response.json([
            { sessionId: SESSION, name: 'target', state: 'online', oneshot: true },
          ])
        return Response.json([])
      }),
    )
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <MenuProbe onChain={vi.fn()} onRename={vi.fn()} onSettings={vi.fn()} />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )

    // the chain entries and settings still do not apply to a one-shot
    fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 30, clientY: 40 })
    expect(await screen.findByRole('menu')).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Chain new session…' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Chain after…' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Agent settings…' })).toBeNull()
    // the stop names the run it ends
    expect(screen.getByRole('menuitem', { name: 'Stop run' })).toBeInTheDocument()
    // the rest stays
    expect(screen.getByRole('menuitem', { name: 'Group…' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Rename…' })).toBeInTheDocument()
  })

  it('opens at a bare press point and reports the rename entry', async () => {
    stubFetch()
    const onRename = vi.fn()
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <HoldProbe onRename={onRename} />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )

    fireEvent.pointerDown(screen.getByTestId('row'))
    await user.click(screen.getByRole('menuitem', { name: 'Rename…' }))

    // the entry reports back and the menu closes behind it
    expect(onRename).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('pins and unpins as the leading entry', async () => {
    localStorage.clear()
    stubFetch()
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <MenuProbe />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )

    fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 30, clientY: 40 })

    // the pin entry leads the menu and flips into the layout profile
    const pin = screen.getAllByRole('menuitem')[0]
    expect(pin).toHaveTextContent('Pin')
    expect(pin).not.toHaveTextContent('Unpin')
    await user.click(pin)
    expect(screen.queryByRole('menu')).toBeNull()
    await waitFor(() => {
      const stored = JSON.parse(localStorage.getItem('swarm.workspace.v1')!)
      expect(stored.focused.pinnedSessionIds).toEqual([SESSION])
    })

    // reopening on the pinned session reads the undo wording
    fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 30, clientY: 40 })
    expect(screen.getAllByRole('menuitem')[0]).toHaveTextContent('Unpin')
    await user.click(screen.getByRole('menuitem', { name: 'Unpin' }))
    expect(screen.queryByRole('menu')).toBeNull()
    await waitFor(() => {
      const stored = JSON.parse(localStorage.getItem('swarm.workspace.v1')!)
      expect(stored.focused.pinnedSessionIds).toEqual([])
    })
  })

  it('groups a whole selection into one new group', async () => {
    const posts: { path: string; body: unknown }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const path = String(url).split('?')[0]
        const method = init?.method ?? 'GET'
        if (path === '/api/me') return Response.json({ username: 'you', via: 'cookie' })
        if (path === '/api/sessions' && method === 'GET')
          return Response.json(
            ['01A', '01B', '01C'].map((sessionId) => ({
              sessionId,
              name: sessionId,
              state: 'online',
            })),
          )
        if (path === '/api/groups' && method === 'POST') {
          posts.push({ path, body: JSON.parse(String(init?.body)) })
          return Response.json({
            id: 'grp_new',
            color: 1,
            members: ['01A', '01B', '01C'],
            createdAt: 0,
            updatedAt: 0,
          })
        }
        if (path === '/api/attention') return Response.json([])
        return Response.json([])
      }),
    )
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <BulkProbe sessionIds={['01A', '01B', '01C']} />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
    await screen.findByText('01C')

    fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 30, clientY: 40 })
    // the single-session entries stand down for a selection
    expect(screen.queryByRole('menuitem', { name: 'Pin' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Group…' })).toBeNull()
    await user.click(screen.getByRole('menuitem', { name: 'Group 3 sessions' }))

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0].body).toEqual({ members: ['01A', '01B', '01C'] })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  })

  it('stands the group entry down when the selection shares one group', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const path = String(url).split('?')[0]
        if (path === '/api/me') return Response.json({ username: 'you', via: 'cookie' })
        if (path === '/api/sessions')
          return Response.json([
            { sessionId: '01A', name: '01A', state: 'online', groupId: 'grp_1' },
            { sessionId: '01B', name: '01B', state: 'online', groupId: 'grp_1' },
          ])
        return Response.json([])
      }),
    )
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <BulkProbe sessionIds={['01A', '01B']} />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
    await screen.findByText('01B')

    fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 30, clientY: 40 })
    expect(await screen.findByRole('menu')).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Group 2 sessions' })).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Dissolve 1 group' })).toBeInTheDocument()
  })

  it('offers grouping to split a subset out of one group', async () => {
    const posts: { members: string[] }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const path = String(url).split('?')[0]
        const method = init?.method ?? 'GET'
        if (path === '/api/me') return Response.json({ username: 'you', via: 'cookie' })
        if (path === '/api/sessions' && method === 'GET')
          return Response.json(
            ['01A', '01B', '01C'].map((sessionId) => ({
              sessionId,
              name: sessionId,
              state: 'online',
              groupId: 'grp_1',
            })),
          )
        if (path === '/api/groups' && method === 'POST') {
          const body = JSON.parse(String(init?.body)) as { members: string[] }
          posts.push(body)
          return Response.json({
            id: 'grp_new',
            color: 1,
            members: body.members,
            createdAt: 0,
            updatedAt: 0,
          })
        }
        if (path === '/api/attention') return Response.json([])
        return Response.json([])
      }),
    )
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <BulkProbe sessionIds={['01A', '01B']} />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
    await screen.findByText('01C')

    fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 30, clientY: 40 })
    // the third member stays unselected, so the pair has a group to form
    await user.click(screen.getByRole('menuitem', { name: 'Group 2 sessions' }))
    await waitFor(() => expect(posts).toEqual([{ members: ['01A', '01B'] }]))
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  })

  it('dissolves every group the selection touches', async () => {
    const deletes: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const path = String(url).split('?')[0]
        const method = init?.method ?? 'GET'
        if (path === '/api/me') return Response.json({ username: 'you', via: 'cookie' })
        if (path === '/api/sessions' && method === 'GET')
          return Response.json([
            { sessionId: '01A', name: '01A', state: 'online', groupId: 'grp_1' },
            { sessionId: '01B', name: '01B', state: 'online', groupId: 'grp_2' },
            { sessionId: '01C', name: '01C', state: 'online' },
          ])
        if (method === 'DELETE' && path.startsWith('/api/groups/')) {
          deletes.push(path)
          return Response.json({})
        }
        if (path === '/api/attention') return Response.json([])
        return Response.json([])
      }),
    )
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <BulkProbe sessionIds={['01A', '01B', '01C']} />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
    await screen.findByText('01C')

    fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 30, clientY: 40 })
    await user.click(screen.getByRole('menuitem', { name: 'Dissolve 2 groups' }))
    // the first click only arms, no request yet
    expect(deletes).toHaveLength(0)
    await user.click(screen.getByRole('menuitem', { name: 'Dissolve?' }))

    await waitFor(() => expect(deletes).toHaveLength(2))
    expect(deletes).toEqual(expect.arrayContaining(['/api/groups/grp_1', '/api/groups/grp_2']))
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  })

  it('stops every live selected session and leaves ended ones', async () => {
    const stops: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const path = String(url).split('?')[0]
        const method = init?.method ?? 'GET'
        if (path === '/api/me') return Response.json({ username: 'you', via: 'cookie' })
        if (path === '/api/sessions' && method === 'GET')
          return Response.json([
            { sessionId: '01A', name: '01A', state: 'online' },
            { sessionId: '01B', name: '01B', state: 'online' },
            { sessionId: '01C', name: '01C', state: 'exited' },
          ])
        if (method === 'POST' && path.endsWith('/stop')) {
          stops.push(path)
          return new Response(null, { status: 204 })
        }
        if (path === '/api/attention') return Response.json([])
        return Response.json([])
      }),
    )
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <BulkProbe sessionIds={['01A', '01B', '01C']} />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
    await screen.findByText('01C')

    fireEvent.contextMenu(screen.getByTestId('row'), { clientX: 30, clientY: 40 })
    await user.click(screen.getByRole('menuitem', { name: 'Stop 2 sessions' }))
    expect(stops).toHaveLength(0)
    await user.click(screen.getByRole('menuitem', { name: 'Stop?' }))

    await waitFor(() => expect(stops).toHaveLength(2))
    expect(stops).toEqual(
      expect.arrayContaining(['/api/sessions/01A/stop', '/api/sessions/01B/stop']),
    )
    expect(stops).not.toContain('/api/sessions/01C/stop')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  })
})
