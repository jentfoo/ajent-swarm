import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'

import { TileTabStrip } from './TileTabStrip'
import { AuthProvider } from '../providers/auth'
import { SwarmProvider } from '../providers/swarm'
import { WorkspaceProvider } from '../providers/workspace'
import { MockWebSocket } from '../test/mockWebSocket'
import { ctlSnapshot } from '../test/ctlSnapshot'
import type { AttentionRow } from '../api/types'

const LEFT = '01LEFTSESSION00001'
const RIGHT = '01RIGHTSESSION0001'

const pane = { id: 'p1', tabs: [LEFT, RIGHT], active: RIGHT }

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
  ]
}

// TileTabStrip renders one pane's tablist: badges on backgrounded attention,
// keyboard activation through the same path a click takes, and the pane's
// add-session picker.
describe('TileTabStrip', () => {
  let sockets: MockWebSocket[]
  let attention: AttentionRow[]

  beforeEach(() => {
    sockets = []
    attention = attentionRows()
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
        if (path === '/api/sessions')
          return Promise.resolve(
            Response.json([
              { sessionId: LEFT, name: 'left', state: 'online', spawnedBy: 'external' },
              { sessionId: RIGHT, name: 'right', state: 'online', spawnedBy: 'external' },
            ]),
          )
        if (path === '/api/attention') return Promise.resolve(Response.json(attention))
        const snap = /\/api\/sessions\/([^/]+)\/snapshot/.exec(path)
        if (snap) return Promise.resolve(Response.json(ctlSnapshot(snap[1])))
        return Promise.resolve(Response.json({}))
      }),
    )
  })

  afterEach(() => {
    sockets = []
    vi.unstubAllGlobals()
  })

  function renderStrip(isFocused = false) {
    const handlers = {
      onActivateTab: vi.fn(),
      onCloseTab: vi.fn(),
      onOpenSession: vi.fn(),
      onStartDrag: vi.fn(),
      onAllowDrop: vi.fn(),
      onDropZone: vi.fn(),
      onDragEnd: vi.fn(),
    }
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <TileTabStrip
                pane={pane}
                isFocused={isFocused}
                hint={null}
                groupHint={false}
                {...handlers}
              />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
    return handlers
  }

  async function mounted() {
    const handlers = renderStrip()
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0))
    act(() => sockets[0].open())
    await screen.findAllByText('left')
    return handlers
  }

  it('badges a background tab whose attention rises', async () => {
    await mounted()
    const badge = document.querySelector('.tile-tab .tab-badge')
    expect(badge).not.toBeNull()
    expect(badge!.className).toContain('needs-input')
  })

  it("stands the badge down on the focused pane's active tab", async () => {
    renderStrip(true)
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0))
    act(() => sockets[0].open())
    await screen.findAllByText('left')
    // the attention rides RIGHT, the focused active tab: its badge stands
    // down, and no background tab carries one
    const badges = document.querySelectorAll('.tab-badge')
    expect(badges).toHaveLength(0)
  })

  it("closes through the tab's close button", async () => {
    const handlers = await mounted()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Close left' }))
    expect(handlers.onCloseTab).toHaveBeenCalledWith('p1', LEFT)
  })

  it('hands focus to the neighbouring tab on close', async () => {
    await mounted()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Close left' }))
    // the tab taking the closed one's place takes the focus
    expect(screen.getByRole('tab', { name: /right/ })).toHaveFocus()
  })

  it('opens the add picker into this pane', async () => {
    const handlers = await mounted()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Add a session to this pane' }))
    await screen.findByRole('menu')
    await user.click(screen.getByRole('menuitem', { name: 'left' }))
    expect(handlers.onOpenSession).toHaveBeenCalledWith(LEFT, 'p1', undefined)
  })
})
