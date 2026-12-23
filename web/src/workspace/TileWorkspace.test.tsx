import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import TileWorkspace from './TileWorkspace'
import { QueueDialog } from './QueueDialog'
import { AuthProvider } from '../providers/auth'
import { SwarmProvider } from '../providers/swarm'
import { WorkspaceProvider } from '../providers/workspace'
import { MockWebSocket } from '../test/mockWebSocket'
import { ctlSnapshot } from '../test/ctlSnapshot'
import type { AttentionRow } from '../api/types'

// The tile surface renders the persisted tree as panes with tab strips,
// badges backgrounded sessions whose attention rises, closes tabs through the
// strip, and navigates to Sessions once the last pane closes. An empty tile
// screen remains only when nothing live could be tiled at all.
const LEFT = '01LEFTSESSION00001'
const RIGHT = '01RIGHTSESSION0001'

const tree = {
  kind: 'split',
  id: 'row1',
  dir: 'row',
  ratio: 0.5,
  a: { kind: 'pane', id: 'p1', tabs: [LEFT], active: LEFT },
  b: { kind: 'pane', id: 'p2', tabs: [RIGHT], active: RIGHT },
}

// One pane holding both sessions with the second active: a strip with a
// background tab to click, walk onto or close.
const stackedTree = {
  kind: 'pane',
  id: 'p1',
  tabs: [LEFT, RIGHT],
  active: RIGHT,
}

// ListingRow is one listing row as the tile tests shape it: identity, state
// and the optional group fold.
interface ListingRow {
  sessionId: string
  name: string
  state: string
  spawnedBy: string
  oneshot?: boolean
  groupId?: string
  groupColor?: number
}

// TileAgain mimics the shell's Tile switcher: tiling is a verb carried by a
// fresh navigation to an explicit open list, identical here across two clicks.
function TileAgain({ open }: { open: string }) {
  const navigate = useNavigate()
  return (
    <button type="button" data-testid="tile-again" onClick={() => navigate(`/tile?open=${open}`)}>
      tile again
    </button>
  )
}

// SearchProbe records the router's query string so tests can assert deep-link
// cleanup; MemoryRouter never touches window.location.
let currentSearch = ''

function SearchProbe() {
  const { search } = useLocation()
  useEffect(() => {
    currentSearch = search
  }, [search])
  return null
}

function attentionRows(): AttentionRow[] {
  return [
    {
      sessionId: RIGHT,
      pid: 2,
      openInteractions: 1,
      running: false,
      idle: false,
      dialogId: 3,
      dialogPrompt: 'allow write?',
      dialogAt: Date.now() - 5_000,
      kind: 'needs-input',
      reason: 'allow write?',
      since: Date.now() - 5_000,
    },
    {
      sessionId: LEFT,
      pid: 1,
      openInteractions: 0,
      running: false,
      idle: true,
      kind: 'awaiting',
      reason: 'waiting for a prompt',
    },
  ]
}

// pendingDialog is one text-answer interaction, paneAnswer finds the card's
// input inside a pane's dock.
function pendingDialog(id: number, prompt: string) {
  return { id, kind: 'input', prompt, text: true }
}

function paneAnswer(paneId: string): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>(`[data-pane-id="${paneId}"] .dialog-card input`)
}

// domPaneIds reads the mounted panes in document order. tileFor mints fresh
// node ids on every run, so a re-tile always lands a different list.
function domPaneIds(): (string | null)[] {
  return [...document.querySelectorAll('[data-pane-id]')].map((el) =>
    el.getAttribute('data-pane-id'),
  )
}

// storedProfile reads the persisted profile, settling the debounced write
// first through the pagehide flush path the app itself uses.
function storedProfile() {
  act(() => {
    window.dispatchEvent(new Event('pagehide'))
  })
  return JSON.parse(localStorage.getItem('swarm.workspace.v1') ?? '{}')
}

// storedRatio reads the persisted ratio a divider drag commits.
function storedRatio(): number {
  return storedProfile().tile.tree.ratio
}

// firstCellFlex reads the split's leading cell width: the rendered share of
// the tree's first child, i.e. what a ratio commit paints.
function firstCellFlex(): string {
  return document.querySelector<HTMLElement>('.tile-cell')!.style.flex
}

// jsdom's frame clock runs on real time, so divider batches are queued and
// flushed by hand: one flush stands in for one paint.
const rafCallbacks = new Map<number, FrameRequestCallback>()
let rafSeq = 0
const realRaf = window.requestAnimationFrame
const realCancelRaf = window.cancelAnimationFrame

function flushFrame() {
  const cbs = [...rafCallbacks.values()]
  rafCallbacks.clear()
  act(() => {
    cbs.forEach((cb) => cb(0))
  })
}

describe('TileWorkspace', () => {
  let sockets: MockWebSocket[]
  let attention: AttentionRow[]
  let listing: ListingRow[]
  let writes: { path: string; body: unknown }[]

  beforeEach(() => {
    localStorage.clear()
    currentSearch = ''
    attention = attentionRows()
    localStorage.setItem(
      'swarm.workspace.v1',
      JSON.stringify({ mode: 'tile', focused: {}, tile: { tree, focusedPaneId: 'p1' } }),
    )
    // jsdom ships no pointer capture, divider drags only need the events
    Element.prototype.setPointerCapture = () => {}
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      rafSeq += 1
      rafCallbacks.set(rafSeq, cb)
      return rafSeq
    }
    window.cancelAnimationFrame = (id: number) => {
      rafCallbacks.delete(id)
    }
    vi.stubGlobal(
      'WebSocket',
      class extends MockWebSocket {
        constructor(url: string) {
          super(url)
          sockets.push(this)
        }
      },
    )
    sockets = []
    listing = [
      { sessionId: LEFT, name: 'left', state: 'online', spawnedBy: 'external' },
      { sessionId: RIGHT, name: 'right', state: 'online', spawnedBy: 'external' },
    ]
    writes = []
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request, init?: RequestInit) => {
        const path = String(url)
          .replace(/^https?:\/\/[^/]+/, '')
          .split('?')[0]
        if (init?.method === 'POST') {
          writes.push({ path, body: JSON.parse(String(init.body ?? '{}')) })
        }
        if (path === '/api/me') {
          return Promise.resolve(Response.json({ username: 'you', via: 'cookie' }))
        }
        if (path === '/api/sessions') return Promise.resolve(Response.json(listing))
        if (path.endsWith('/group')) {
          return Promise.resolve(Response.json({ id: 'grp_1', color: 3, members: [LEFT, RIGHT] }))
        }
        if (path === '/api/attention') return Promise.resolve(Response.json(attention))
        if (path === '/api/saved-sessions') return Promise.resolve(Response.json([]))
        if (path === '/api/models/options') return Promise.resolve(Response.json([]))
        const snap = /\/api\/sessions\/([^/]+)\/snapshot/.exec(path)
        if (snap) return Promise.resolve(Response.json(ctlSnapshot(snap[1])))
        if (path.endsWith('/candidates')) {
          return Promise.resolve(Response.json({ head: '', candidates: [] }))
        }
        return Promise.resolve(Response.json({}))
      }),
    )
  })

  afterEach(() => {
    sockets = []
    Reflect.deleteProperty(Element.prototype, 'setPointerCapture')
    window.requestAnimationFrame = realRaf
    window.cancelAnimationFrame = realCancelRaf
    rafCallbacks.clear()
    vi.unstubAllGlobals()
  })

  function renderTile(initial = '/tile', retileOpen?: string) {
    return render(
      <MemoryRouter initialEntries={[initial]}>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              {retileOpen !== undefined && <TileAgain open={retileOpen} />}
              <SearchProbe />
              <Routes>
                <Route path="/tile" element={<TileWorkspace />} />
                {/* last-pane close lands here instead of an empty tile screen */}
                <Route
                  path="/sessions"
                  element={<div data-testid="sessions-screen">Sessions</div>}
                />
              </Routes>
              <QueueDialog />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
  }

  // pinnedDivider mounts a split with its divider, pinning the split's box
  // (jsdom has no layout) so a drag's clientX maps to a clean ratio: x within
  // 0..1000.
  async function pinnedDivider(fixture = tree): Promise<HTMLElement> {
    localStorage.setItem(
      'swarm.workspace.v1',
      JSON.stringify({ mode: 'tile', focused: {}, tile: { tree: fixture, focusedPaneId: 'p1' } }),
    )
    renderTile()
    await screen.findAllByText('right') // the persisted split rendered its divider
    const split = document.querySelector('.tile-split')
    const divider = document.querySelector('.tile-divider')
    if (!(split instanceof HTMLElement) || !(divider instanceof HTMLElement)) {
      throw new Error('no tile split mounted')
    }
    vi.spyOn(split, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 600))
    return divider
  }

  // renderStacked mounts the stacked tree and waits for its pane to land.
  async function renderStacked(): Promise<void> {
    localStorage.setItem(
      'swarm.workspace.v1',
      JSON.stringify({
        mode: 'tile',
        focused: {},
        tile: { tree: stackedTree, focusedPaneId: 'p1' },
      }),
    )
    renderTile()
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0))
    act(() => sockets[0].open())
    await screen.findAllByText('right')
  }

  it('renders the persisted tree as panes and hosts each active tab', async () => {
    renderTile()
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0))
    act(() => sockets[0].open())

    await waitFor(() => {
      const opens = sockets[0].sent.map((raw) => JSON.parse(raw))
      expect(opens).toContainEqual({ type: 'subscribe', sessionId: LEFT })
      expect(opens).toContainEqual({ type: 'subscribe', sessionId: RIGHT })
    })

    // two panes, one each, the tree survived the round trip through storage
    expect(document.querySelectorAll('[data-pane-id]')).toHaveLength(2)
    expect(document.querySelector('[data-pane-id="p1"]')?.className).toContain('focused')

    // the backgrounded session with a dialog badges, the focused one does not
    const badges = document.querySelectorAll('.tab-badge.needs-input')
    expect(badges).toHaveLength(1)
    expect(badges[0].getAttribute('aria-label')).toBe('needs input')
  })

  it('gives dialog autofocus to the focused pane only', async () => {
    renderTile()
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0))
    act(() => sockets[0].open())
    await waitFor(() => {
      const opens = sockets[0].sent.map((raw) => JSON.parse(raw))
      expect(opens).toContainEqual({ type: 'subscribe', sessionId: LEFT })
      expect(opens).toContainEqual({ type: 'subscribe', sessionId: RIGHT })
    })

    // a text answer rises in the backgrounded pane first
    act(() => {
      sockets[0].message({
        type: 'event',
        sessionId: RIGHT,
        event: { event: 'interaction.pending', seq: 1, data: pendingDialog(3, 'background key?') },
      })
    })
    expect(await screen.findByText('background key?')).toBeInTheDocument()

    // cross-pane theft is the bug the focus policy exists for, attention
    // surfaces it instead (the badge case above covers that claim)
    const background = paneAnswer('p2')
    expect(background).not.toBeNull()
    expect(document.activeElement).not.toBe(background)

    // the focused pane's own dialog takes the caret on mount
    act(() => {
      sockets[0].message({
        type: 'event',
        sessionId: LEFT,
        event: { event: 'interaction.pending', seq: 1, data: pendingDialog(4, 'focused key?') },
      })
    })
    expect(await screen.findByText('focused key?')).toBeInTheDocument()
    expect(document.activeElement).toBe(paneAnswer('p1'))
  })

  it('closes a tab through the strip and keeps the sibling pane', async () => {
    renderTile()
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0))
    act(() => sockets[0].open())
    // the tab strips render alongside each pane's add-session picker menu
    await screen.findAllByText('right')

    const user = userEvent.setup()
    await user.click(screen.getByLabelText('Close right'))

    // the pane emptied away, the left pane remains as the whole tree
    await waitFor(() => expect(document.querySelectorAll('[data-pane-id]')).toHaveLength(1))
    expect(document.querySelector('[data-pane-id="p1"]')).not.toBeNull()
    const stored = storedProfile()
    expect(stored.tile.tree.kind).toBe('pane') // the split rebalanced away
  })

  it('auto-tiles reachable sessions when no panes are open', async () => {
    localStorage.setItem(
      'swarm.workspace.v1',
      JSON.stringify({ mode: 'tile', focused: {}, tile: { tree: null } }),
    )
    renderTile()

    // both live sessions split into their own panes without any clicks
    await waitFor(() => expect(document.querySelectorAll('[data-pane-id]')).toHaveLength(2))
    expect(storedProfile().tile.tree.kind).toBe('split')
  })

  it('retiles exactly the requested open list over a persisted tree', async () => {
    // a stale single-pane arrangement must not swallow the explicit request
    localStorage.setItem(
      'swarm.workspace.v1',
      JSON.stringify({
        mode: 'tile',
        focused: {},
        tile: { tree: { kind: 'pane', id: 'p1', tabs: [LEFT], active: LEFT } },
      }),
    )
    renderTile('/tile?open=' + LEFT + ',' + RIGHT)

    await waitFor(() => expect(document.querySelectorAll('[data-pane-id]')).toHaveLength(2))
    expect(storedProfile().tile.tree.kind).toBe('split')
  })

  it('tiles three requested sessions into three panes', async () => {
    const THIRD = '01THIRDSESSION000001'
    localStorage.setItem(
      'swarm.workspace.v1',
      JSON.stringify({ mode: 'tile', focused: {}, tile: { tree: null } }),
    )
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request) => {
        const path = String(url)
          .replace(/^https?:\/\/[^/]+/, '')
          .split('?')[0]
        if (path === '/api/me') {
          return Promise.resolve(Response.json({ username: 'you', via: 'cookie' }))
        }
        if (path === '/api/sessions') {
          return Promise.resolve(
            Response.json([
              { sessionId: LEFT, name: 'left', state: 'online', spawnedBy: 'external' },
              { sessionId: RIGHT, name: 'right', state: 'online', spawnedBy: 'external' },
              { sessionId: THIRD, name: 'third', state: 'online', spawnedBy: 'external' },
            ]),
          )
        }
        if (path === '/api/attention') return Promise.resolve(Response.json([]))
        const snap = /\/api\/sessions\/([^/]+)\/snapshot/.exec(path)
        if (snap) return Promise.resolve(Response.json(ctlSnapshot(snap[1])))
        return Promise.resolve(Response.json({}))
      }),
    )
    renderTile('/tile?open=' + [LEFT, RIGHT, THIRD].join(','))

    await waitFor(() => expect(document.querySelectorAll('[data-pane-id]')).toHaveLength(3))
  })

  it('tiles a repeated open entry as twin panes', async () => {
    // resuming an already running session lists one id twice: the selection
    // carries that duplication, so both instances land in their own pane
    renderTile('/tile?open=' + LEFT + ',' + LEFT)

    await waitFor(() => expect(document.querySelectorAll('[data-pane-id]')).toHaveLength(2))
    const names = [...document.querySelectorAll('.tab-name')].map((el) => el.textContent)
    expect(names).toEqual(['left', 'left'])
  })

  it('retiles on a repeated identical open request', async () => {
    localStorage.setItem(
      'swarm.workspace.v1',
      JSON.stringify({ mode: 'tile', focused: {}, tile: { tree: null } }),
    )
    renderTile('/tile?open=' + LEFT + ',' + RIGHT, LEFT + ',' + RIGHT)

    await waitFor(() => expect(domPaneIds()).toHaveLength(2))
    const first = domPaneIds()

    // the same live set navigates again: every pane is rebuilt, not swallowed
    const user = userEvent.setup()
    await user.click(screen.getByTestId('tile-again'))
    await waitFor(() => expect(domPaneIds()).not.toEqual(first))
    expect(domPaneIds()).toHaveLength(2)
  })

  it('drops a fully stale open list', async () => {
    localStorage.setItem(
      'swarm.workspace.v1',
      JSON.stringify({ mode: 'tile', focused: {}, tile: { tree: null } }),
    )
    renderTile('/tile?open=01STALESESSION000001')

    // once the roster loads and nothing resolves, the request gives up: the
    // URL cleans up and the normal empty state auto-tiles what is live now
    await waitFor(() => expect(document.querySelectorAll('[data-pane-id]')).toHaveLength(2))
    expect(storedProfile().tile.tree.kind).toBe('split')
    expect(currentSearch).toBe('')
  })

  it('stale open list with nothing live', async () => {
    localStorage.setItem(
      'swarm.workspace.v1',
      JSON.stringify({ mode: 'tile', focused: {}, tile: { tree: null } }),
    )
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request) => {
        const path = String(url)
          .replace(/^https?:\/\/[^/]+/, '')
          .split('?')[0]
        if (path === '/api/me') {
          return Promise.resolve(Response.json({ username: 'you', via: 'cookie' }))
        }
        if (path === '/api/sessions' || path === '/api/attention') {
          return Promise.resolve(Response.json([]))
        }
        return Promise.resolve(Response.json({}))
      }),
    )
    renderTile('/tile?open=01STALESESSION000001')

    // the screen at rest matches a plain empty visit, only the URL differs
    expect(await screen.findByText('No live sessions to open.')).toBeInTheDocument()
    expect(screen.getByText('No panes open.')).toBeInTheDocument()
    await waitFor(() => expect(currentSearch).toBe(''))
  })

  it('applies partial stale open lists', async () => {
    localStorage.setItem(
      'swarm.workspace.v1',
      JSON.stringify({ mode: 'tile', focused: {}, tile: { tree: null } }),
    )
    renderTile('/tile?open=' + LEFT + ',01STALESESSION000001')

    // the request applies exactly what resolved, never waiting on the rest
    await waitFor(() => expect(document.querySelectorAll('[data-pane-id]')).toHaveLength(1))
    const names = [...document.querySelectorAll('.tab-name')].map((el) => el.textContent)
    expect(names).toEqual(['left'])
  })

  it('leaves tile mode for sessions when the last pane closes', async () => {
    localStorage.setItem(
      'swarm.workspace.v1',
      JSON.stringify({ mode: 'tile', focused: {}, tile: { tree }, focusedPaneId: 'p1' }),
    )
    renderTile()
    await screen.findAllByText('right')

    // closing the last tab empties the tree, auto-tiling must not re-seed it
    const user = userEvent.setup()
    await user.click(screen.getByLabelText('Close right'))
    await waitFor(() => expect(document.querySelectorAll('[data-pane-id]')).toHaveLength(1))

    // the final close hands off to Sessions instead of the empty state
    await user.click(screen.getByLabelText('Close left'))
    expect(await screen.findByTestId('sessions-screen')).toBeInTheDocument()
    expect(screen.queryByText('No panes open.')).not.toBeInTheDocument()

    // the emptied arrangement is what persists for a later plain visit
    expect(storedProfile().tile.tree).toBeNull()
  })

  it('opens the + picker into a body-level menu past pane clipping', async () => {
    renderTile()
    // the tab strips render alongside each pane's add-session picker trigger
    await screen.findAllByText('right')

    const user = userEvent.setup()
    await user.click(screen.getAllByLabelText('Add a session to this pane')[0])

    // jsdom has no layout, so placement is the claim under test: the menu
    // portals out of .tile-pane, where overflow:hidden used to cut it off
    const menus = document.querySelectorAll('.tile-menu')
    expect(menus).toHaveLength(1)
    const menu = menus[0]
    expect(menu.parentElement).toBe(document.body)
    // the named role element sits inside the layer, the filter header above it
    const list = within(menu as HTMLElement).getByRole('menu', { name: 'Sessions' })
    const filter = within(menu as HTMLElement).getByRole('searchbox', { name: 'Filter sessions' })
    expect(list).not.toContainElement(filter)
    expect(menu).toContainElement(filter)
    expect(within(list).getByRole('menuitem', { name: 'left' })).toBeInTheDocument()
  })

  it('lists every session in the picker, grid filters aside', async () => {
    await renderStacked()

    const user = userEvent.setup()
    await user.click(screen.getAllByLabelText('Add a session to this pane')[0])
    const menu = document.querySelector('.tile-menu') as HTMLElement

    // the grid's state filter and urgency sort live on SessionsHome only: the
    // picker keeps its text filter and offers every session
    expect(within(menu).getByRole('menuitem', { name: 'left' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'right' })).toBeInTheDocument()
    expect(within(menu).queryByRole('combobox')).not.toBeInTheDocument()
  })

  it('narrows the picker rows and opens the chosen session', async () => {
    const THIRD = '01THIRDSESSION000001'
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request) => {
        const path = String(url)
          .replace(/^https?:\/\/[^/]+/, '')
          .split('?')[0]
        if (path === '/api/me') {
          return Promise.resolve(Response.json({ username: 'you', via: 'cookie' }))
        }
        if (path === '/api/sessions') {
          return Promise.resolve(
            Response.json([
              { sessionId: LEFT, name: 'left', state: 'online', spawnedBy: 'external' },
              { sessionId: RIGHT, name: 'right', state: 'online', spawnedBy: 'external' },
              { sessionId: THIRD, name: 'third', state: 'online', spawnedBy: 'external' },
            ]),
          )
        }
        if (path === '/api/attention') return Promise.resolve(Response.json(attention))
        if (path === '/api/saved-sessions') return Promise.resolve(Response.json([]))
        if (path === '/api/models/options') return Promise.resolve(Response.json([]))
        const snap = /\/api\/sessions\/([^/]+)\/snapshot/.exec(path)
        if (snap) return Promise.resolve(Response.json(ctlSnapshot(snap[1])))
        return Promise.resolve(Response.json({}))
      }),
    )
    localStorage.setItem(
      'swarm.workspace.v1',
      JSON.stringify({
        mode: 'tile',
        focused: {},
        tile: { tree: stackedTree, focusedPaneId: 'p1' },
      }),
    )
    renderTile()
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0))
    act(() => sockets[0].open())
    await screen.findAllByText('right')

    const user = userEvent.setup()
    await user.click(screen.getAllByLabelText('Add a session to this pane')[0])
    const menu = document.querySelector('.tile-menu') as HTMLElement
    const box = within(menu).getByRole('searchbox', { name: 'Filter sessions' })

    // the query narrows by display name, dropping the other rows
    await user.type(box, 'third')
    expect(within(menu).getByRole('menuitem', { name: 'third' })).toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem', { name: 'left' })).not.toBeInTheDocument()

    // opening still targets exactly the chosen session
    await user.click(within(menu).getByRole('menuitem', { name: 'third' }))
    await waitFor(() => {
      const opens = sockets[0].sent.map((raw) => JSON.parse(raw))
      expect(opens).toContainEqual({ type: 'subscribe', sessionId: THIRD })
    })
    expect(document.querySelectorAll('.tile-tab')).toHaveLength(3)
  })

  it('splits a picker-filtered session into its own pane', async () => {
    await renderStacked()

    const user = userEvent.setup()
    await user.click(screen.getAllByLabelText('Add a session to this pane')[0])
    const menu = document.querySelector('.tile-menu') as HTMLElement
    const box = within(menu).getByRole('searchbox', { name: 'Filter sessions' })
    await user.type(box, 'left')
    expect(within(menu).queryByRole('menuitem', { name: 'right' })).not.toBeInTheDocument()

    await user.click(within(menu).getByRole('button', { name: 'Split pane with left' }))
    // the chosen session lands in a fresh pane beside the split
    await waitFor(() => expect(domPaneIds()).toHaveLength(2))
    expect(storedProfile().tile.tree.kind).toBe('split')
  })

  it('separates a picker filter miss from an empty roster', async () => {
    await renderStacked()

    const user = userEvent.setup()
    await user.click(screen.getAllByLabelText('Add a session to this pane')[0])
    const menu = document.querySelector('.tile-menu') as HTMLElement
    const box = within(menu).getByRole('searchbox', { name: 'Filter sessions' })

    await user.type(box, 'zzz')
    expect(within(menu).getByText('No sessions match.')).toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem')).not.toBeInTheDocument()

    // escape clears the query first, the rows return before any close claims it
    await user.keyboard('{Escape}')
    expect(box).toHaveValue('')
    expect(within(menu).getByRole('menuitem', { name: 'right' })).toBeInTheDocument()
  })

  it('presents an activated tab fresh instead of reusing the last view', async () => {
    await renderStacked()

    // transient chrome opens over the active session
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Rewind' }))
    expect(
      await screen.findByRole('dialog', { name: 'Rewind to an earlier point' }),
    ).toBeInTheDocument()

    // closing it activates the neighbor tab: a fresh view, no leftover dialog,
    // and the newly shown session subscribes
    await user.click(screen.getByLabelText('Close right'))
    expect(
      screen.queryByRole('dialog', { name: 'Rewind to an earlier point' }),
    ).not.toBeInTheDocument()
    await waitFor(() => {
      const opens = sockets[0].sent.map((raw) => JSON.parse(raw))
      expect(opens).toContainEqual({ type: 'subscribe', sessionId: LEFT })
    })
  })

  it('activates a background tab when clicked', async () => {
    await renderStacked()

    const activeName = () => document.querySelector('.tile-tab.active .tab-name')?.textContent
    expect(activeName()).toBe('right')

    const user = userEvent.setup()
    await user.click(screen.getByText('left', { selector: '.tab-name' }))

    // the pane swapped to the clicked session, which mounts its own view
    expect(activeName()).toBe('left')
    await waitFor(() => {
      const opens = sockets[0].sent.map((raw) => JSON.parse(raw))
      expect(opens).toContainEqual({ type: 'subscribe', sessionId: LEFT })
    })

    // the swap persists with focus kept on the pane
    const stored = storedProfile()
    expect(stored.tile.tree.active).toBe(LEFT)
    expect(stored.tile.focusedPaneId).toBe('p1')
  })

  it('queues a follow-up from a tab right-click', async () => {
    await renderStacked()

    const tab = screen.getByRole('tab', { name: /left/ })
    fireEvent.contextMenu(tab)

    // the pointer menu's one entry lands the follow-up draft on the shared
    // queue dialog with the right-clicked session as the parent
    await userEvent.setup().click(screen.getByRole('menuitem', { name: 'Chain new session…' }))
    expect(
      await screen.findByRole('dialog', { name: 'Chain new session after left' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('renders the strip as a tablist with a roving tab stop', async () => {
    await renderStacked()

    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((tab) => tab.getAttribute('tabindex'))).toEqual(['-1', '0'])
    expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['false', 'true'])

    // each tab selects the pane's one panel, labeled by the active tab
    const panel = screen.getByRole('tabpanel')
    expect(tabs.map((tab) => tab.getAttribute('aria-controls'))).toEqual([panel.id, panel.id])
    expect(panel.getAttribute('aria-labelledby')).toBe(tabs[1].id)
    expect(screen.getByRole('tablist')).toBeInTheDocument()
  })

  it('activates a focused tab with Enter and Space', async () => {
    await renderStacked()

    const activeName = () => document.querySelector('.tile-tab.active .tab-name')?.textContent
    const user = userEvent.setup()
    screen.getByRole('tab', { name: /left/ }).focus() // a background tab
    await user.keyboard('{Enter}')

    // the pane swapped to the keyboard-activated session, which subscribes
    expect(activeName()).toBe('left')
    await waitFor(() => {
      const opens = sockets[0].sent.map((raw) => JSON.parse(raw))
      expect(opens).toContainEqual({ type: 'subscribe', sessionId: LEFT })
    })

    // Space activates back, like a native control
    screen.getByRole('tab', { name: /right/ }).focus()
    await user.keyboard(' ')
    expect(activeName()).toBe('right')

    // the keyboard swap persists with focus kept on the pane, like a click
    const stored = storedProfile()
    expect(stored.tile.tree.active).toBe(RIGHT)
    expect(stored.tile.focusedPaneId).toBe('p1')
  })

  it('walks tabs with arrows and Home or End without selecting', async () => {
    await renderStacked()

    const tabs = screen.getAllByRole('tab')
    const user = userEvent.setup()
    tabs[1].focus() // the active tab holds the strip's tab stop
    await user.keyboard('{ArrowLeft}')
    expect(document.activeElement).toBe(tabs[0])
    await user.keyboard('{ArrowLeft}') // wraps around the strip's end
    expect(document.activeElement).toBe(tabs[1])
    await user.keyboard('{Home}')
    expect(document.activeElement).toBe(tabs[0])
    await user.keyboard('{End}')
    expect(document.activeElement).toBe(tabs[1])

    // walking only moves focus: activation stays a deliberate key or click
    expect(document.querySelector('.tile-tab.active .tab-name')?.textContent).toBe('right')
  })

  it('leaves workspace arrow chords alone', async () => {
    await renderStacked()

    // Mod and Alt arrows move pane focus and resize splits: focus resting on
    // a tab must not turn them into tab walking
    const tabs = screen.getAllByRole('tab')
    const user = userEvent.setup()
    tabs[1].focus()
    await user.keyboard('{Meta>}{ArrowRight}{/Meta}')
    expect(document.activeElement).toBe(tabs[1])
    await user.keyboard('{Alt>}{ArrowLeft}{/Alt}')
    expect(document.activeElement).toBe(tabs[1])
  })

  it('keeps the strip close button native on Enter', async () => {
    await renderStacked()

    // Enter on the strip's inner control closes it: the tab's own binding
    // never intercepts a control inside it
    const user = userEvent.setup()
    screen.getByLabelText('Close right').focus()
    await user.keyboard('{Enter}')

    await waitFor(() => expect(document.querySelectorAll('.tile-tab')).toHaveLength(1))
    expect(document.querySelector('.tile-tab.active .tab-name')?.textContent).toBe('left')
  })

  it('announces badge kinds in human words', async () => {
    attention = [
      {
        sessionId: RIGHT,
        pid: 2,
        openInteractions: 0,
        running: false,
        idle: true,
        lastTurnEnd: Date.now() - 60_000,
        lastStop: 'end_turn',
        kind: 'needs-review',
        reason: 'turn complete',
        since: Date.now() - 60_000,
      },
      attentionRows()[1], // LEFT stays neutral
    ]
    renderTile()
    await screen.findAllByText('right')

    // the class carries the kind for color, the label carries the words, the
    // backgrounded pane badges while the focused one stays clean
    const badges = document.querySelectorAll('.tab-badge.needs-review')
    expect(badges).toHaveLength(1)
    expect(badges[0].getAttribute('aria-label')).toBe('needs review')
  })

  it('marks a one-shot tab with the bare glyph', async () => {
    listing = [
      { sessionId: LEFT, name: 'left', state: 'online', spawnedBy: 'external' },
      { sessionId: RIGHT, name: 'right', state: 'online', spawnedBy: 'external', oneshot: true },
    ]
    renderTile()
    await screen.findAllByText('right')

    // the glyph alone keeps the strip narrow
    const marks = document.querySelectorAll('.tile-tab .tab-oneshot')
    expect(marks).toHaveLength(1)
    expect(marks[0].getAttribute('aria-label')).toBe('one-shot')
    expect(marks[0].closest('.tile-tab')?.querySelector('.tab-name')?.textContent).toBe('right')
  })

  it('shows the empty state when no sessions are live', async () => {
    localStorage.setItem(
      'swarm.workspace.v1',
      JSON.stringify({ mode: 'tile', focused: {}, tile: { tree: null } }),
    )
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request) => {
        const path = String(url)
          .replace(/^https?:\/\/[^/]+/, '')
          .split('?')[0]
        if (path === '/api/me') {
          return Promise.resolve(Response.json({ username: 'you', via: 'cookie' }))
        }
        if (path === '/api/sessions' || path === '/api/attention') {
          return Promise.resolve(Response.json([]))
        }
        return Promise.resolve(Response.json({}))
      }),
    )
    renderTile()

    expect(await screen.findByText('No panes open.')).toBeInTheDocument()
    expect(await screen.findByText('No live sessions to open.')).toBeInTheDocument()
  })

  it('offers the empty workspace a picker that populates the tree', async () => {
    localStorage.setItem(
      'swarm.workspace.v1',
      JSON.stringify({ mode: 'tile', focused: {}, tile: { tree: null } }),
    )
    // one ended session: nothing auto-tiles, so the empty state stays up
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request) => {
        const path = String(url)
          .replace(/^https?:\/\/[^/]+/, '')
          .split('?')[0]
        if (path === '/api/me') {
          return Promise.resolve(Response.json({ username: 'you', via: 'cookie' }))
        }
        if (path === '/api/sessions') {
          return Promise.resolve(
            Response.json([
              { sessionId: LEFT, name: 'left', state: 'exited', spawnedBy: 'external' },
            ]),
          )
        }
        if (path === '/api/attention') return Promise.resolve(Response.json([]))
        return Promise.resolve(Response.json({}))
      }),
    )
    renderTile()

    expect(await screen.findByText('No panes open.')).toBeInTheDocument()
    expect(screen.getByText('No live sessions to open.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open Sessions' })).toHaveAttribute('href', '/sessions')

    // the picker opens into the null tree through openInTree
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Open a session' }))
    const menu = document.querySelector('.tile-menu') as HTMLElement
    expect(
      within(menu).queryByRole('button', { name: 'Split pane with left' }),
    ).not.toBeInTheDocument()
    await user.click(within(menu).getByRole('menuitem', { name: 'left' }))

    await waitFor(() => expect(document.querySelectorAll('[data-pane-id]')).toHaveLength(1))
    const stored = storedProfile().tile.tree
    expect(stored.kind).toBe('pane')
    expect(stored.tabs).toEqual([LEFT])
  })

  it('batches divider moves into one commit per frame', async () => {
    const divider = await pinnedDivider()

    fireEvent.pointerDown(divider, { pointerId: 1, isPrimary: true, clientX: 500, clientY: 300 })
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 600, clientY: 300 })
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 800, clientY: 300 })

    // moves within a frame commit nothing per event, the tree holds its share
    expect(firstCellFlex()).toBe('0 0 calc(50% - 3px)')

    // one paint lands the latest position in a single commit
    flushFrame()
    expect(firstCellFlex()).toBe('0 0 calc(80% - 3px)')
    expect(storedRatio()).toBeCloseTo(0.8)
  })

  it('commits the pending move when the drag ends within a frame', async () => {
    const divider = await pinnedDivider()

    fireEvent.pointerDown(divider, { pointerId: 1, isPrimary: true, clientX: 500, clientY: 300 })
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 800, clientY: 300 })
    fireEvent.pointerUp(divider, { pointerId: 1, clientX: 800, clientY: 300 })

    // the release lands the final ratio now, without waiting for a paint
    expect(firstCellFlex()).toBe('0 0 calc(80% - 3px)')
    expect(storedRatio()).toBeCloseTo(0.8)
  })

  it('resizes the split through a divider drag', async () => {
    const divider = await pinnedDivider()

    fireEvent.pointerDown(divider, { pointerId: 1, isPrimary: true, clientX: 500, clientY: 300 })
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 800, clientY: 300 })
    flushFrame()
    fireEvent.pointerUp(divider, { pointerId: 1, clientX: 800, clientY: 300 })

    expect(storedRatio()).toBeCloseTo(0.8)
  })

  it('stops resizing when the drag is cancelled mid-gesture', async () => {
    const divider = await pinnedDivider()

    fireEvent.pointerDown(divider, { pointerId: 1, isPrimary: true, clientX: 500, clientY: 300 })
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 800, clientY: 300 })
    flushFrame()
    // the system takes the pointer back: the drag ends where it last applied
    fireEvent.pointerCancel(divider, { pointerId: 1 })
    expect(storedRatio()).toBeCloseTo(0.8)

    // movement with no drag live must not keep resizing the split
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 100, clientY: 300 })
    expect(storedRatio()).toBeCloseTo(0.8)
  })

  it('ends the drag when the divider loses pointer capture', async () => {
    const divider = await pinnedDivider()

    fireEvent.pointerDown(divider, { pointerId: 1, isPrimary: true, clientX: 500, clientY: 300 })
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 800, clientY: 300 })
    // capture stolen or dropped mid-gesture is an ending like any other: the
    // pending move lands, then nothing feeds the split anymore
    fireEvent(divider, new PointerEvent('lostpointercapture', { pointerId: 1, bubbles: true }))
    expect(storedRatio()).toBeCloseTo(0.8)

    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 100, clientY: 300 })
    expect(storedRatio()).toBeCloseTo(0.8)
  })

  it('ignores another pointer while a divider drag is live', async () => {
    const divider = await pinnedDivider()

    fireEvent.pointerDown(divider, { pointerId: 1, isPrimary: true, clientX: 500, clientY: 300 })
    // a second finger wandering over the divider must not move the split
    fireEvent.pointerMove(divider, { pointerId: 2, clientX: 100, clientY: 300 })
    expect(firstCellFlex()).toBe('0 0 calc(50% - 3px)')

    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 800, clientY: 300 })
    flushFrame()
    fireEvent.pointerUp(divider, { pointerId: 1, clientX: 800, clientY: 300 })
    expect(storedRatio()).toBeCloseTo(0.8)
  })

  it('a second press never adopts the live drag', async () => {
    const divider = await pinnedDivider()
    const captured: number[] = []
    vi.spyOn(divider, 'setPointerCapture').mockImplementation((id: number) => {
      captured.push(id)
    })

    fireEvent.pointerDown(divider, { pointerId: 1, isPrimary: true, clientX: 500, clientY: 300 })
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 800, clientY: 300 })
    // a second contact pressing in mid-drag neither takes the capture nor
    // jumps the ratio to its position
    fireEvent.pointerDown(divider, { pointerId: 2, isPrimary: true, clientX: 100, clientY: 300 })
    expect(captured).toEqual([1])
    fireEvent.pointerMove(divider, { pointerId: 2, clientX: 100, clientY: 300 })
    fireEvent.pointerUp(divider, { pointerId: 2, clientX: 100, clientY: 300 })
    flushFrame()
    expect(storedRatio()).toBeCloseTo(0.8)

    // the first pointer's release still ends the resize
    fireEvent.pointerUp(divider, { pointerId: 1, clientX: 800, clientY: 300 })
    fireEvent.pointerMove(divider, { pointerId: 2, clientX: 100, clientY: 300 })
    expect(storedRatio()).toBeCloseTo(0.8)
  })

  it('a non-primary contact never starts a resize', async () => {
    const divider = await pinnedDivider()
    const capture = vi.spyOn(divider, 'setPointerCapture')

    // a second finger's contact (another touch held elsewhere) starts nothing
    fireEvent.pointerDown(divider, { pointerId: 2, isPrimary: false, clientX: 800, clientY: 300 })
    expect(capture).not.toHaveBeenCalled()
    fireEvent.pointerMove(divider, { pointerId: 2, clientX: 800, clientY: 300 })
    flushFrame()
    fireEvent.pointerUp(divider, { pointerId: 2, clientX: 800, clientY: 300 })
    expect(firstCellFlex()).toBe('0 0 calc(50% - 3px)')
    expect(storedRatio()).toBeCloseTo(0.5)
  })

  it('commits a pending frame against the freshest tree', async () => {
    // pane p1 holds a background tab, so a strip click reshapes the tree
    // without touching the split
    const stacked = {
      ...tree,
      a: { kind: 'pane', id: 'p1', tabs: [LEFT, RIGHT], active: LEFT },
    }
    const divider = await pinnedDivider(stacked)

    fireEvent.pointerDown(divider, { pointerId: 1, isPrimary: true, clientX: 500, clientY: 300 })
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 800, clientY: 300 })

    const pane = within(document.querySelector('[data-pane-id="p1"]') as HTMLElement)
    await userEvent.click(pane.getByText('right', { selector: '.tab-name' }))

    // the frame lands the drag's ratio on the new tree, the activation made
    // while it was pending survives instead of being reverted
    flushFrame()
    const stored = storedProfile()
    expect(stored.tile.tree.ratio).toBeCloseTo(0.8)
    expect(stored.tile.tree.a.active).toBe(RIGHT)
  })

  it('drops a pending frame when its divider unmounts', async () => {
    const divider = await pinnedDivider()

    fireEvent.pointerDown(divider, { pointerId: 1, isPrimary: true, clientX: 500, clientY: 300 })
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 800, clientY: 300 })

    // a plain click closes the tab with no pointerdown render first, so the
    // split collapses while the frame is pending: it must never resurrect it
    fireEvent.click(screen.getByLabelText('Close right'))
    flushFrame()

    expect(document.querySelectorAll('[data-pane-id]')).toHaveLength(1)
    expect(storedProfile().tile.tree.kind).toBe('pane')
  })

  // dataTransferStub is jsdom's dataTransfer stand-in for the HTML5 gestures.
  const dataTransferStub = { setData: () => {}, effectAllowed: '' }

  // dropEvent builds a drop jsdom cannot: DragEvent is missing there, so the
  // modifier and dataTransfer ride a plain event through defineProperty.
  function dropEvent(name: string, opts: { altKey?: boolean } = {}): Event {
    const ev = new Event(name, { bubbles: true, cancelable: true })
    Object.defineProperty(ev, 'dataTransfer', { value: dataTransferStub })
    Object.defineProperty(ev, 'altKey', { value: opts.altKey === true })
    return ev
  }

  // tabNamed finds one tab by its name, the strips hold one tab per session.
  function tabNamed(name: string): HTMLElement {
    return [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) =>
      el.textContent?.includes(name),
    )!
  }

  // dragOnto drags one tab and drops it over any element: a tab, a strip or
  // an edge zone.
  async function dragOnto(from: string, onto: Element, opts: { altKey?: boolean } = {}) {
    await screen.findByRole('tab', { name: new RegExp(from) })
    const source = tabNamed(from)
    act(() => {
      source.dispatchEvent(dropEvent('dragstart'))
      onto.dispatchEvent(dropEvent('dragover', opts))
      onto.dispatchEvent(dropEvent('drop', opts))
      source.dispatchEvent(new Event('dragend', { bubbles: true }))
    })
  }

  // dragBetween drags one pane's tab and drops it over the other pane's strip.
  function dragBetween(from: string, ontoPane: string, opts: { altKey?: boolean } = {}) {
    return dragOnto(from, document.querySelector(`[data-pane-id="${ontoPane}"] .tile-tabs`)!, opts)
  }

  it('an Alt drop on a tab groups instead of moving', async () => {
    renderTile()
    const target = await screen.findByRole('tab', { name: /right/ })
    const source = screen.getByRole('tab', { name: /left/ })
    act(() => {
      source.dispatchEvent(dropEvent('dragstart'))
      target.dispatchEvent(dropEvent('dragover', { altKey: true }))
    })
    // the hovered tab highlights whole as a group target, never as a move caret
    await waitFor(() => expect(target).toHaveClass('group-target'))
    expect(target).not.toHaveClass('drop-before')
    act(() => {
      target.dispatchEvent(dropEvent('drop', { altKey: true }))
      source.dispatchEvent(new Event('dragend', { bubbles: true }))
    })

    // the dropped-on tab anchors, the dragged session joins its group; the
    // tree stays as arranged and nothing else writes
    await waitFor(() => {
      expect(writes).toEqual([{ path: `/api/sessions/${RIGHT}/group`, body: { otherId: LEFT } }])
    })
    expect(domPaneIds()).toHaveLength(2)
    expect(storedProfile().tile.tree).toEqual(tree)
  })

  it('an Alt drop on the strip groups into the active tab', async () => {
    renderTile()
    // the strip zone resolves to the pane's active tab, right here
    await dragBetween('left', 'p2', { altKey: true })
    await waitFor(() => {
      expect(writes).toEqual([{ path: `/api/sessions/${RIGHT}/group`, body: { otherId: LEFT } }])
    })
  })

  it('an Alt drop onto an ended tab groups nothing', async () => {
    // listed and grouped, so the exited tab keeps its dot, yet an ended
    // session never anchors a drop
    listing = [
      { sessionId: LEFT, name: 'left', state: 'online', spawnedBy: 'external' },
      {
        sessionId: RIGHT,
        name: 'right',
        state: 'exited',
        spawnedBy: 'external',
        groupId: 'grp_1',
        groupColor: 3,
      },
    ]
    renderTile()
    const target = await screen.findByRole('tab', { name: /right/ })
    await waitFor(() => expect(target.querySelector('.group-dot')).not.toBeNull())
    const source = screen.getByRole('tab', { name: /left/ })
    act(() => {
      source.dispatchEvent(dropEvent('dragstart'))
      target.dispatchEvent(dropEvent('dragover', { altKey: true }))
    })
    expect(target).not.toHaveClass('group-target')
    act(() => {
      target.dispatchEvent(dropEvent('drop', { altKey: true }))
      source.dispatchEvent(new Event('dragend', { bubbles: true }))
    })
    expect(writes).toEqual([])
    expect(domPaneIds()).toHaveLength(2)
  })

  it('a plain drop onto the strip still moves the tab', async () => {
    localStorage.setItem(
      'swarm.workspace.v1',
      JSON.stringify({
        mode: 'tile',
        focused: {},
        tile: {
          tree: { kind: 'pane', id: 'p1', tabs: [LEFT, RIGHT], active: LEFT },
          focusedPaneId: 'p1',
        },
      }),
    )
    render(
      <MemoryRouter initialEntries={['/tile']}>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <Routes>
                <Route path="/tile" element={<TileWorkspace />} />
              </Routes>
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )

    // the strip drops at the end: both tabs land in the strip's pane
    await dragBetween('left', 'p1')
    expect(domPaneIds()).toHaveLength(1)
    expect(storedProfile().tile.tree.kind).toBe('pane')
  })
})
