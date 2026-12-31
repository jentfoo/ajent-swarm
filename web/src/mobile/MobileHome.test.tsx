import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useSearchParams } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import MobileHome from './MobileHome'
import EndedSessionScreen from './EndedSessionScreen'
import { AuthProvider } from '../providers/auth'
import { SwarmProvider } from '../providers/swarm'
import { WorkspaceProvider } from '../providers/workspace'

// Responsive smoke over the mobile launcher at its breakpoint: discovery rows,
// section links, and the launch form's workspace reveal. The backend round
// trip runs against fetch mocks shaped exactly like the Go handlers answer.
// Pull-to-refresh re-reads both listings in place, past the touch threshold.

const LIVE = '01LIVESESSION000000'
const ENDED = '01ENDEDSESSION00000'
const OTHER = '01OTHERSESSION0000'

function liveRow() {
  return [
    {
      sessionId: LIVE,
      name: '',
      title: 'fix login flow',
      workspace: '/home/you/project',
      state: 'online',
      seatHeld: true,
      seatHolder: 'swarm',
      seatOurs: false,
      running: true,
      idle: false,
      lastTurnEnd: 100,
      openInteractions: 0,
      spawnedBy: 'swarm',
    },
    {
      sessionId: ENDED,
      workspace: '/home/you/old',
      state: 'exited',
      exitedAt: 5,
      seatHeld: false,
      seatOurs: false,
      running: false,
      idle: false,
      openInteractions: 0,
      spawnedBy: 'swarm',
    },
  ]
}

// SearchProbe shows the live query string, so tests can assert what the URL
// actually carries without mounting extra chrome.
function SearchProbe() {
  const [params] = useSearchParams()
  return <div data-testid="search">{params.toString()}</div>
}

describe('MobileHome', () => {
  let fetcher: ReturnType<typeof buildFetcher>

  function buildFetcher() {
    const impl = vi.fn(async (url: string | URL, _init?: RequestInit) => {
      const path = String(url).split('?')[0]
      if (path === '/api/me')
        return Response.json({ username: 'you', via: 'cookie', home: '/home/you' })
      if (path === '/api/sessions') return Response.json(liveRow())
      if (path === '/api/attention') return Response.json([])
      if (path === '/api/models/options') return Response.json([])
      if (path === '/api/saved-sessions') return Response.json([])
      throw new Error(`unexpected fetch ${String(url)}`)
    })
    return impl
  }

  beforeEach(() => {
    fetcher = buildFetcher()
    vi.stubGlobal('fetch', fetcher)
    localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function renderHome(initialEntry = '/') {
    return render(
      <MemoryRouter initialEntries={[initialEntry]}>
        {/* location probe outside the provider stack, for URL assertions */}
        <SearchProbe />
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <Routes>
                <Route path="/" element={<MobileHome />} />
                <Route path="/m/read/:sessionId" element={<EndedSessionScreen />} />
              </Routes>
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
  }

  it('titles the tab after the launcher', async () => {
    renderHome()

    await screen.findByText('fix login flow')
    expect(document.title).toBe('Sessions · ajent-swarm')
  })

  it('lists live sessions by title with status badges', async () => {
    renderHome()

    // the stored swarm title wins over names and paths
    expect(await screen.findByText('fix login flow')).toBeInTheDocument()
    expect(screen.getByText('running')).toBeInTheDocument()
    expect(screen.getByText('ended')).toBeInTheDocument()
  })

  it('places the launch section above the session list', async () => {
    renderHome()

    const launch = await screen.findByRole('button', { name: 'Launch…' })
    const list = screen.getByLabelText('Live sessions')
    expect(launch.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('keeps the launcher closed without ?new=1', async () => {
    renderHome('/')
    await screen.findByText('fix login flow')

    // the form stays one tap away instead of pushing the session list down
    expect(screen.queryByLabelText('Working directory')).not.toBeInTheDocument()
  })

  it('opens the launcher for ?new=1 and clears the param', async () => {
    renderHome('/?new=1')

    // the manifest shortcut's deep link opens the form without a tap
    expect(screen.getByLabelText('Working directory')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Hide' })).toBeInTheDocument()

    // the param is spent once consumed, so a refresh does not reopen it
    await waitFor(() => expect(screen.getByTestId('search').textContent).toBe(''))
    // and spending it must not collapse the form it opened
    expect(screen.getByLabelText('Working directory')).toBeInTheDocument()
  })

  it('shows launcher sections for jobs and settings', async () => {
    renderHome()

    expect(await screen.findByTestId('link-jobs')).toHaveAttribute('href', '/jobs')
    expect(screen.getByTestId('link-settings')).toHaveAttribute('href', '/m/settings')

    // the launch form preselects the most recent workspace, the custom path
    // reveals on demand
    await userEvent.setup().click(screen.getByRole('button', { name: 'Launch…' }))
    expect(screen.getByLabelText('Working directory')).toHaveValue('/home/you/project')
    expect(screen.queryByTestId('custom-workspace')).not.toBeInTheDocument()
    await userEvent.setup().selectOptions(screen.getByLabelText('Working directory'), '')
    expect(screen.getByTestId('custom-workspace')).toBeInTheDocument()
  })

  it('launches new sessions under the most recent workspace', async () => {
    fetcher.mockImplementation(async (url: string | URL, init?: RequestInit) => {
      const path = String(url).split('?')[0]
      if (path === '/api/me')
        return Response.json({ username: 'you', via: 'cookie', home: '/home/you' })
      if (path === '/api/sessions' && init?.method === 'POST') {
        expect(JSON.parse(String(init.body))).toEqual({
          workspace: '/home/you/project',
          mode: 'new',
        })
        return Response.json({ sessionId: '01NEWSESSION0000000', pid: 7 })
      }
      if (path === '/api/sessions') return Response.json(liveRow())
      if (path === '/api/attention' || path === '/api/models/options') return Response.json([])
      if (path === '/api/saved-sessions') return Response.json([])
      throw new Error(`unexpected fetch ${String(url)}`)
    })

    renderHome()
    await screen.findByText('fix login flow')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Launch…' }))

    // the seed satisfies the workspace requirement without any user pick
    const launch = screen.getByTestId('launch-new')
    expect(launch).toBeEnabled()
    await user.click(launch)
    await vi.waitFor(() => {
      expect(
        fetcher.mock.calls.some(
          ([u, init]) => String(u) === '/api/sessions' && init?.method === 'POST',
        ),
      ).toBe(true)
    })
  })

  it('opens an ended row read-only transcript route', async () => {
    fetcher.mockImplementation(async (url: string | URL) => {
      const path = String(url).split('?')[0]
      if (path === '/api/me')
        return Response.json({ username: 'you', via: 'cookie', home: '/home/you' })
      if (path === '/api/sessions') return Response.json(liveRow())
      if (path === '/api/attention') return Response.json([])
      if (path === '/api/models/options') return Response.json([])
      if (path === '/api/saved-sessions') {
        return Response.json([{ id: ENDED, target: ENDED, workspace: '/home/you/old' }])
      }
      if (path === `/api/saved-sessions/${ENDED}/entries`) {
        return Response.json({ entries: [], cursor: '' })
      }
      throw new Error(`unexpected fetch ${String(url)}`)
    })

    renderHome()

    // the ended row navigates to its read-only transcript with a Resume button
    // label and path line both read ~/old for an untitled session, so tap the
    // row element itself rather than either text node
    await screen.findAllByText('~/old')
    const user = userEvent.setup()
    await user.click(document.querySelector(`[data-session-id="${ENDED}"]`)!)
    expect(await screen.findByRole('heading', { name: 'Ended session' })).toBeInTheDocument()
    expect(screen.getByTestId('resume-ended')).toBeInTheDocument()
  })

  it('resumes an ended session headlessly from its transcript', async () => {
    fetcher.mockImplementation(async (url: string | URL, init?: RequestInit) => {
      const path = String(url).split('?')[0]
      if (path === '/api/me')
        return Response.json({ username: 'you', via: 'cookie', home: '/home/you' })
      if (path === '/api/sessions' && init?.method === 'POST') {
        expect(JSON.parse(String(init.body))).toEqual({
          workspace: '/home/you/old',
          mode: 'resume',
          target: ENDED,
        })
        return Response.json({ sessionId: '01RESUMED000000000', pid: 42 })
      }
      if (path === '/api/sessions') return Response.json(liveRow())
      if (path === '/api/attention') return Response.json([])
      if (path === '/api/models/options') return Response.json([])
      if (path === '/api/saved-sessions') {
        return Response.json([{ id: ENDED, target: ENDED, workspace: '/home/you/old' }])
      }
      if (path === `/api/saved-sessions/${ENDED}/entries`) {
        return Response.json({ entries: [], cursor: '' })
      }
      throw new Error(`unexpected fetch ${String(url)}`)
    })

    // untitled rows repeat ~/old in label and path, so tap the row element
    renderHome()
    await screen.findAllByText('~/old')
    const user = userEvent.setup()
    await user.click(document.querySelector(`[data-session-id="${ENDED}"]`)!)
    await user.click(screen.getByTestId('resume-ended'))

    // the launch body rode the recorded workspace and resume target
    await vi.waitFor(() => {
      const launches = fetcher.mock.calls.filter(
        ([u, init]) => String(u) === '/api/sessions' && init?.method === 'POST',
      )
      expect(launches).toHaveLength(1)
    })
  })

  it('refuses blocked recordings on the switcher and saved rows', async () => {
    fetcher.mockImplementation(async (url: string | URL) => {
      const path = String(url).split('?')[0]
      if (path === '/api/me')
        return Response.json({ username: 'you', via: 'cookie', home: '/home/you' })
      if (path === '/api/sessions') return Response.json(liveRow())
      if (path === '/api/attention' || path === '/api/models/options') return Response.json([])
      if (path === '/api/saved-sessions') {
        return Response.json([
          {
            id: ENDED,
            target: ENDED,
            workspace: '/home/you/old',
            updatedMs: 0,
            messages: 1,
            blocked: true,
            live: false,
          },
        ])
      }
      throw new Error(`unexpected fetch ${String(url)}`)
    })

    renderHome()
    // the ended switcher row marks the recording and drops its resume action
    expect(await screen.findAllByText('newer format')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument()

    // the saved-resume list disables the same recording's button
    await userEvent.setup().click(screen.getByRole('button', { name: 'Launch…' }))
    expect(await screen.findAllByText('newer format')).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Resume' })).toBeDisabled()
  })

  it('refreshes the listings and digest on pull down', async () => {
    // the pull's saved re-read holds until released, so the refreshing state
    // is observable rather than a transient flash
    let savedCalls = 0
    let sessionCalls = 0
    let attentionCalls = 0
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    fetcher.mockImplementation(async (url: string | URL, init?: RequestInit) => {
      const path = String(url).split('?')[0]
      if (path === '/api/sessions' && init?.method === 'POST') {
        return Response.json({ sessionId: '01RESUMED000000000', pid: 42 })
      }
      if (path === '/api/me')
        return Response.json({ username: 'you', via: 'cookie', home: '/home/you' })
      if (path === '/api/sessions') {
        sessionCalls++
        return Response.json(liveRow())
      }
      if (path === '/api/attention') {
        attentionCalls++
        return Response.json([])
      }
      if (path === '/api/models/options') return Response.json([])
      if (path === '/api/saved-sessions') {
        savedCalls++
        return savedCalls > 1 ? gate.then(() => Response.json([])) : Response.json([])
      }
      throw new Error(`unexpected fetch ${String(url)}`)
    })

    renderHome()
    await screen.findByText('fix login flow')
    // the launcher's own mount read lands independently of the roster row, so
    // wait it out rather than racing the two replies under load
    await vi.waitFor(() => expect(savedCalls).toBe(1))
    const sessionsBefore = sessionCalls
    const attentionBefore = attentionCalls

    const home = document.querySelector('.mobile-home') as HTMLElement
    fireEvent.touchStart(home, { touches: [{ clientY: 400 }] })
    fireEvent.touchMove(home, { touches: [{ clientY: 480 }] })
    fireEvent.touchEnd(home, { touches: [], changedTouches: [{ clientY: 480 }] })

    // all three reads re-fire immediately rather than waiting out a cadence
    await vi.waitFor(() => expect(savedCalls).toBe(2))
    expect(sessionCalls).toBeGreaterThan(sessionsBefore)
    expect(attentionCalls).toBeGreaterThan(attentionBefore)
    expect(screen.getByText('Refreshing…')).toBeInTheDocument()

    // the status floats out of flow instead of opening a line above the
    // launcher, so its appearance cannot shift content beneath a gesture
    expect(screen.getByText('Refreshing…')).toHaveClass('pull-refresh')
    const launchSection = screen.getByLabelText('New session')
    expect(home.firstElementChild).toBe(launchSection)

    // role="status" announces the text alone, the arc glyph is decoration
    expect(screen.getByText('Refreshing…').firstElementChild).toHaveAttribute('aria-hidden', 'true')

    act(() => release())
    await waitFor(() => expect(screen.queryByText('Refreshing…')).not.toBeInTheDocument())
  })

  it('resumes a saved recording typed by id', async () => {
    fetcher.mockImplementation(async (url: string | URL, init?: RequestInit) => {
      const path = String(url).split('?')[0]
      if (path === '/api/me')
        return Response.json({ username: 'you', via: 'cookie', home: '/home/you' })
      if (path === '/api/sessions' && init?.method === 'POST') {
        expect(JSON.parse(String(init.body))).toEqual({
          workspace: '/home/you/project',
          mode: 'resume',
          target: ENDED,
        })
        return Response.json({ sessionId: '01RESUMED000000000', pid: 7 })
      }
      if (path === '/api/sessions') return Response.json(liveRow())
      if (path === '/api/attention' || path === '/api/models/options') return Response.json([])
      if (path === '/api/saved-sessions') {
        return Response.json([{ id: ENDED, target: ENDED, workspace: '/home/you/old' }])
      }
      throw new Error(`unexpected fetch ${String(url)}`)
    })

    renderHome()
    await screen.findByText('fix login flow')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Launch…' }))

    await user.type(screen.getByLabelText('Session id or name (optional)'), ENDED)
    await user.click(screen.getByTestId('launch-new'))

    await vi.waitFor(() => {
      const launches = fetcher.mock.calls.filter(
        ([u, init]) => String(u) === '/api/sessions' && init?.method === 'POST',
      )
      expect(launches).toHaveLength(1)
    })
  })

  it('creates or resumes by name', async () => {
    fetcher.mockImplementation(async (url: string | URL, init?: RequestInit) => {
      const path = String(url).split('?')[0]
      if (path === '/api/me')
        return Response.json({ username: 'you', via: 'cookie', home: '/home/you' })
      if (path === '/api/sessions' && init?.method === 'POST') {
        expect(JSON.parse(String(init.body))).toEqual({
          workspace: '/home/you/project',
          mode: 'session',
          target: 'nightly',
        })
        return Response.json({ sessionId: '01NEWSESSION0000000', pid: 7 })
      }
      if (path === '/api/sessions') return Response.json(liveRow())
      if (path === '/api/attention' || path === '/api/models/options') return Response.json([])
      if (path === '/api/saved-sessions') return Response.json([])
      throw new Error(`unexpected fetch ${String(url)}`)
    })

    renderHome()
    await screen.findByText('fix login flow')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Launch…' }))

    await user.type(screen.getByLabelText('Session id or name (optional)'), 'nightly')
    await user.click(screen.getByTestId('launch-new'))

    await vi.waitFor(() => {
      const launches = fetcher.mock.calls.filter(
        ([u, init]) => String(u) === '/api/sessions' && init?.method === 'POST',
      )
      expect(launches).toHaveLength(1)
    })
  })

  it('refuses a blocked typed id', async () => {
    fetcher.mockImplementation(async (url: string | URL) => {
      const path = String(url).split('?')[0]
      if (path === '/api/me')
        return Response.json({ username: 'you', via: 'cookie', home: '/home/you' })
      if (path === '/api/sessions') return Response.json(liveRow())
      if (path === '/api/attention' || path === '/api/models/options') return Response.json([])
      if (path === '/api/saved-sessions') {
        return Response.json([
          {
            id: ENDED,
            target: ENDED,
            workspace: '/home/you/old',
            updatedMs: 0,
            messages: 1,
            blocked: true,
            live: false,
          },
        ])
      }
      throw new Error(`unexpected fetch ${String(url)}`)
    })

    renderHome()
    await screen.findByText('fix login flow')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Launch…' }))

    await user.type(screen.getByLabelText('Session id or name (optional)'), ENDED)

    // the refusal names itself and stands the launch down before any POST
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Recorded in a newer format, so this session cannot be resumed.',
    )
    expect(screen.getByTestId('launch-new')).toBeDisabled()
    expect(
      fetcher.mock.calls.some(
        ([u, init]) => String(u) === '/api/sessions' && init?.method === 'POST',
      ),
    ).toBe(false)
  })

  it('caps the saved list and narrows it by the target', async () => {
    const recorded = Array.from({ length: 12 }, (_, i) => ({
      id: `01SAVED${String(i).padStart(12, '0')}`,
      target: `01SAVED${String(i).padStart(12, '0')}`,
      workspace: '/home/you/old',
    }))
    fetcher.mockImplementation(async (url: string | URL, init?: RequestInit) => {
      const path = String(url).split('?')[0]
      if (path === '/api/me')
        return Response.json({ username: 'you', via: 'cookie', home: '/home/you' })
      if (path === '/api/sessions' && init?.method === 'POST') {
        return Response.json({ sessionId: '01RESUMED000000000', pid: 7 })
      }
      if (path === '/api/sessions') return Response.json(liveRow())
      if (path === '/api/attention' || path === '/api/models/options') return Response.json([])
      if (path === '/api/saved-sessions') return Response.json(recorded)
      throw new Error(`unexpected fetch ${String(url)}`)
    })

    renderHome()
    await screen.findByText('fix login flow')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Launch…' }))

    // the empty target caps the list and says what it hid
    const savedRows = () =>
      within(screen.getByLabelText('Saved sessions')).getAllByRole('button', { name: 'Resume' })
    expect(await screen.findAllByRole('button', { name: 'Resume' })).toHaveLength(11) // the ended row's inline resume rides along
    expect(savedRows()).toHaveLength(10)
    expect(
      screen.getByText(
        'Showing the 10 most recent of 12 recorded sessions; type an id or name above to narrow.',
      ),
    ).toBeInTheDocument()

    // typing narrows past the cap
    await user.type(screen.getByLabelText('Session id or name (optional)'), recorded[3]!.id)
    expect(savedRows()).toHaveLength(1)
    expect(screen.queryByText(/most recent of/)).not.toBeInTheDocument()
  })

  it('filters the rows by name and workspace', async () => {
    fetcher.mockImplementation(async (url: string | URL) => {
      const path = String(url).split('?')[0]
      if (path === '/api/me')
        return Response.json({ username: 'you', via: 'cookie', home: '/home/you' })
      if (path === '/api/sessions')
        return Response.json([
          { ...liveRow()[0]!, workspace: '/home/you/project' },
          { ...liveRow()[0]!, sessionId: OTHER, title: 'other work', workspace: '/srv/other' },
        ])
      if (path === '/api/attention' || path === '/api/models/options') return Response.json([])
      if (path === '/api/saved-sessions') return Response.json([])
      throw new Error(`unexpected fetch ${String(url)}`)
    })

    renderHome()
    await screen.findByText('fix login flow')
    expect(screen.getByText('other work')).toBeInTheDocument()

    const user = userEvent.setup()
    await user.type(screen.getByRole('searchbox', { name: 'Filter sessions' }), '/srv')

    expect(screen.queryByText('fix login flow')).not.toBeInTheDocument()
    expect(screen.getByText('other work')).toBeInTheDocument()
    // the count trails the keystrokes through its announce debounce
    expect(await screen.findByText('1 of 2 sessions')).toBeInTheDocument()
  })

  it('offers Clear filters on a miss', async () => {
    renderHome()
    await screen.findByText('fix login flow')

    const user = userEvent.setup()
    await user.type(screen.getByRole('searchbox', { name: 'Filter sessions' }), 'zzz')

    expect(screen.getByText('No sessions match “zzz”.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(screen.getByText('fix login flow')).toBeInTheDocument()
    expect(screen.getByText('ended')).toBeInTheDocument()
  })

  it('narrows the rows through the group strip', async () => {
    fetcher.mockImplementation(async (url: string | URL) => {
      const path = String(url).split('?')[0]
      if (path === '/api/me')
        return Response.json({ username: 'you', via: 'cookie', home: '/home/you' })
      if (path === '/api/sessions')
        return Response.json([
          { ...liveRow()[0]!, groupId: 'grp_1', groupName: 'the task', groupColor: 2 },
          {
            ...liveRow()[0]!,
            sessionId: OTHER,
            title: 'other work',
            groupId: 'grp_1',
            groupName: 'the task',
            groupColor: 2,
          },
          { ...liveRow()[1]!, sessionId: '01LOOSE000000000' },
        ])
      if (path === '/api/attention' || path === '/api/models/options') return Response.json([])
      if (path === '/api/saved-sessions') return Response.json([])
      throw new Error(`unexpected fetch ${String(url)}`)
    })

    renderHome()
    await screen.findByText('fix login flow')
    expect(screen.getByText('other work')).toBeInTheDocument()

    const user = userEvent.setup()
    // the strip's own dot, not the row dots wearing the same group name
    const stripDot = () =>
      within(document.querySelector('.rail-filter')!).getByRole('button', { name: 'the task' })
    await user.click(stripDot())

    // the strip narrows to the dot's members, the loose row waits behind it
    expect(screen.getByText('fix login flow')).toBeInTheDocument()
    expect(screen.getByText('other work')).toBeInTheDocument()
    expect(screen.queryByText('ended')).not.toBeInTheDocument()

    // All restores the whole launcher
    await user.click(screen.getByRole('button', { name: 'All' }))
    expect(screen.getByText('ended')).toBeInTheDocument()

    // pressing the active dot again clears it too
    await user.click(stripDot())
    expect(screen.queryByText('ended')).not.toBeInTheDocument()
    await user.click(stripDot())
    expect(screen.getByText('ended')).toBeInTheDocument()
  })

  it('keeps short pulls from refreshing', async () => {
    renderHome()
    await screen.findByText('fix login flow')

    const savedCalls = () =>
      fetcher.mock.calls.filter(([u]) => String(u).endsWith('/api/saved-sessions')).length
    const before = savedCalls()

    const home = document.querySelector('.mobile-home') as HTMLElement
    fireEvent.touchStart(home, { touches: [{ clientY: 400 }] })
    fireEvent.touchMove(home, { touches: [{ clientY: 430 }] })
    fireEvent.touchEnd(home, { touches: [], changedTouches: [{ clientY: 430 }] })

    expect(savedCalls()).toBe(before)
  })
})
