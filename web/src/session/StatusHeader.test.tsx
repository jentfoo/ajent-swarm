import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { StatusHeader } from './StatusHeader'
import { ToastProvider } from '../ui/toastContext'
import { oneshotTitle } from './OneshotBadge'
import type { CtlState, SessionInfo, SessionStatus } from '../api/types'
import { AuthProvider } from '../providers/auth'
import { SwarmProvider } from '../providers/swarm'
import { WorkspaceProvider } from '../providers/workspace'
import { MockWebSocket } from '../test/mockWebSocket'

// The header carries identity: the swarm listing's label beside the short
// session id. The mode menu it renders has its own file, ui/ModeMenu.test.tsx.

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn(async (url: string | URL) => {
    if (String(url).endsWith('/api/me')) return Response.json({ username: 'you' })
    return Response.json([])
  })
  vi.stubGlobal('fetch', fetchMock)
  // SwarmProvider connects a socket on mount, a silent stand-in keeps jsdom
  // from attempting a real one
  vi.stubGlobal('WebSocket', MockWebSocket)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function snapFor(overrides: Partial<CtlState> = {}): CtlState {
  return {
    session: { id: '01HWYSF8G2XK' },
    workspace: '/w',
    cwd: '/w',
    head: '',
    model: {
      key: 'p/m',
      short: '',
      window: 0,
      caps: { reasoning: false, images: false, parallelToolCalls: false },
    },
    permission: '',
    tools: [],
    usage: { turns: 0, total: zero(), child: zero(), estimatedTurns: 0 },
    context: { used: 0, window: 0, reserve: 0, compact: 0, estimated: false },
    running: false,
    idle: true,
    spinning: false,
    queued: 0,
    activity: [],
    status: {},
    seat: { held: false, yours: false },
    ...overrides,
  }
}

function zero() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 }
}

// headerTree mounts the header inside its providers, since identity reads the
// swarm listing and the badge reads the workspace attention model. A router
// wraps it because the workspace provider routes notification click-through.
function headerTree(snap: CtlState) {
  return <ToastProvider push={() => 0}>{headerShell(snap)}</ToastProvider>
}

function headerShell(snap: CtlState) {
  return (
    <MemoryRouter>
      <AuthProvider>
        <SwarmProvider>
          <WorkspaceProvider>
            <StatusHeader sessionId={snap.session.id} snap={snap} />
          </WorkspaceProvider>
        </SwarmProvider>
      </AuthProvider>
    </MemoryRouter>
  )
}

describe('StatusHeader identity', () => {
  const ID = '01HWYSF8G2XKABCDEF'

  function listingRow(overrides: Partial<SessionStatus> = {}): SessionStatus {
    return {
      sessionId: ID,
      state: 'online',
      seatHeld: false,
      seatOurs: false,
      running: false,
      idle: true,
      queued: 0,
      openInteractions: 0,
      spawnedBy: 'swarm',
      ...overrides,
    }
  }

  function renderNamed(listing: SessionStatus[], session: SessionInfo = { id: ID }) {
    fetchMock.mockImplementation(async (url: string | URL) => {
      if (String(url).endsWith('/api/sessions')) return Response.json(listing)
      return Response.json([])
    })
    return render(headerTree(snapFor({ session })))
  }

  it('shows the listing label beside the short session id', async () => {
    renderNamed([listingRow({ title: 'nightly sweep' })])

    expect(await screen.findByText('nightly sweep')).toBeInTheDocument()
    expect(screen.getByText('01HWYSF8…')).toHaveClass('header-session-id')
  })

  it('sizes the session title through the shared page-title class', async () => {
    renderNamed([listingRow({ title: 'nightly sweep' })])

    // the stylesheet owns the scale; no inline body-size reset remains on titles
    const title = await screen.findByRole('heading', { level: 1, name: /nightly sweep/ })
    expect(title).toHaveClass('page-title')
    expect(title).not.toHaveAttribute('style')
  })

  it('prefers the listing label over the snapshot name', async () => {
    renderNamed([listingRow({ title: 'stored title' })], { id: ID, name: 'agent name' })

    expect(await screen.findByText('stored title')).toBeInTheDocument()
    expect(screen.queryByText('agent name')).not.toBeInTheDocument()
  })

  it('shows the short id alone when no listing row exists', async () => {
    renderNamed([])

    expect(await screen.findByText('01HWYSF8…')).toBeInTheDocument()
    expect(document.querySelector('.header-session-id')).not.toBeInTheDocument()
  })
})

describe('StatusHeader badge', () => {
  const ID = '01BADGESOURCE0001'

  function renderBadged(snap: CtlState, attention: unknown[]) {
    fetchMock.mockImplementation(async (url: string | URL) => {
      if (String(url).endsWith('/api/attention')) return Response.json(attention)
      return Response.json([])
    })
    return render(headerTree(snap))
  }

  it('badges a running turn', async () => {
    renderBadged(snapFor({ session: { id: ID }, running: true, idle: false }), [])

    const badge = await screen.findByText('running')
    expect(badge).toHaveClass('accent')
  })

  it('badges a resting session idle', async () => {
    renderBadged(snapFor({ session: { id: ID } }), [])

    expect(await screen.findByText('idle')).toBeInTheDocument()
    expect(screen.queryByText('running')).not.toBeInTheDocument()
  })

  it('flips to needs input while the turn still runs, like the switcher', async () => {
    // the digest carries the open dialog: a parked turn reads blocked on the
    // human, not making progress, exactly as the switcher rows rank it
    renderBadged(snapFor({ session: { id: ID }, running: true, idle: false }), [
      {
        sessionId: ID,
        openInteractions: 1,
        running: true,
        idle: false,
        dialogId: 4,
        dialogPrompt: 'allow write?',
        kind: 'needs-input',
        reason: 'allow write?',
      },
    ])

    const badge = await screen.findByText('needs input')
    expect(badge).toHaveClass('danger')
    expect(screen.queryByText('running')).not.toBeInTheDocument()
  })
})

describe('StatusHeader one-shot', () => {
  const ID = '01HEADERONESHOT0001'

  it('marks a one-shot run right after the status badge', async () => {
    render(headerTree(snapFor({ session: { id: ID }, running: true, idle: false, oneshot: true })))

    const status = await screen.findByText('running')
    const mark = screen.getByText('one-shot')
    expect(mark).toHaveClass('badge', 'oneshot')
    expect(mark).toHaveAttribute('title', oneshotTitle)
    // the shape follows the kind, ahead of the mode and model controls
    expect(mark.previousElementSibling).toBe(status)
  })

  it('stays quiet on every other run shape', async () => {
    render(headerTree(snapFor({ session: { id: ID } })))

    expect(await screen.findByText('idle')).toBeInTheDocument()
    expect(document.querySelector('.oneshot')).not.toBeInTheDocument()
  })

  it('stands down every control without a verb', async () => {
    render(headerTree(snapFor({ session: { id: ID }, oneshot: true })))

    // ajent serves steering and the interrupt alone on a one-shot, so these
    // controls have no verb to act on
    await screen.findByText('one-shot')
    expect(screen.queryByTitle('Permission mode')).not.toBeInTheDocument()
    expect(screen.queryByTitle('Toggle tools')).not.toBeInTheDocument()
    expect(screen.queryByTitle('Switch model')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Agent settings' })).not.toBeInTheDocument()
  })

  it('reads the model chip only', async () => {
    render(
      headerTree(
        snapFor({
          session: { id: ID },
          oneshot: true,
          model: {
            key: 'p/m',
            short: 'm',
            window: 0,
            caps: { reasoning: false, images: false, parallelToolCalls: false },
          },
        }),
      ),
    )

    const chip = await screen.findByTitle('Model')
    expect(chip).toHaveTextContent('m')
    expect(chip).toHaveClass('badge', 'accent', 'model-chip')
  })
})

describe('StatusHeader group chip', () => {
  const ID = '01GROUPCHIP0000001'

  // one listing row for the header's session, titled so the roster's landing
  // is observable
  function row(overrides: Partial<SessionStatus> = {}): SessionStatus {
    return {
      sessionId: ID,
      state: 'online',
      seatHeld: false,
      seatOurs: false,
      running: false,
      idle: true,
      queued: 0,
      openInteractions: 0,
      spawnedBy: 'swarm',
      ...overrides,
    }
  }

  function renderChip(listing: SessionStatus[]) {
    fetchMock.mockImplementation(async (url: string | URL) => {
      if (String(url).endsWith('/api/sessions')) return Response.json(listing)
      return Response.json([])
    })
    return render(headerTree(snapFor({ session: { id: ID } })))
  }

  it('chips a named group after the status badge', async () => {
    const { container } = renderChip([
      row({ title: 'nightly sweep', groupId: 'grp_1', groupName: 'the task', groupColor: 3 }),
    ])

    // the chip rides the listing, so it lands once the roster does
    const chip = await screen.findByRole('button', { name: 'the task' })
    expect(chip).toHaveClass('group-chip')
    // after the badge in the header's own order, before the mode menu
    const badges = container.querySelector('.session-header')!.children
    const names = [...badges].map((el) => el.className)
    expect(names.findIndex((c) => c.includes('badge'))).toBeLessThan(
      names.findIndex((c) => c.includes('group-chip')),
    )
  })

  it('leaves an unnamed group unchipped', async () => {
    renderChip([row({ title: 'nightly sweep', groupId: 'grp_1' })])

    await screen.findByText('nightly sweep')
    expect(document.querySelector('.group-chip')).not.toBeInTheDocument()
  })
})
