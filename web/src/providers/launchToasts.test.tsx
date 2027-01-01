import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AuthProvider } from './auth'
import { LaunchToastProvider } from './launchToasts'
import { notifyLaunchToast } from '../state/launchToasts'
import { SwarmProvider } from './swarm'
import { reportLaunchGroup } from '../hooks/reportLaunchGroup'
import { MockWebSocket } from '../test/mockWebSocket'

// The launch grouping announcement: the provider drains a queued request on
// mount, renders the action control, dismisses the row after a successful
// action and refreshes the listings. An undo dissolves or removes without
// pausing the directory, and a paused directory resumes from its own row.

function stubRoutes(extra: Record<string, () => Response> = {}) {
  const routes = new Map<string, () => Response>([
    ['/api/me', () => Response.json({ username: 'you', via: 'cookie', home: '/home/you' })],
    ['/api/sessions', () => Response.json([])],
    ['/api/attention', () => Response.json([])],
    ...Object.entries(extra),
  ])
  vi.stubGlobal('WebSocket', MockWebSocket)
  const fetchSpy = vi.fn((url: string | URL, _init?: RequestInit) => {
    const path = String(url).split('?')[0]
    const respond = routes.get(path)
    if (!respond) throw new Error(`unexpected fetch ${path}`)
    return Promise.resolve(respond())
  })
  vi.stubGlobal('fetch', fetchSpy)
  return fetchSpy
}

function renderProvider() {
  return render(
    <AuthProvider>
      <SwarmProvider>
        <LaunchToastProvider>{null}</LaunchToastProvider>
      </SwarmProvider>
    </AuthProvider>,
  )
}

describe('LaunchToastProvider', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('dismisses the row after an undo and refreshes the listings', async () => {
    const fetchSpy = stubRoutes()

    notifyLaunchToast({
      text: 'Created a group with 2 sessions from /repo.',
      action: { label: 'Undo', run: async () => ({ refresh: true }) },
    })

    renderProvider()

    expect(
      await screen.findByText('Created a group with 2 sessions from /repo.'),
    ).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Undo' }))

    await waitFor(() => {
      expect(
        screen.queryByText('Created a group with 2 sessions from /repo.'),
      ).not.toBeInTheDocument()
    })
    // the undo's refresh re-read both listings
    expect(
      fetchSpy.mock.calls.filter(([u]) => String(u).split('?')[0] === '/api/sessions'),
    ).toHaveLength(2)
    expect(
      fetchSpy.mock.calls.filter(([u]) => String(u).split('?')[0] === '/api/attention'),
    ).toHaveLength(2)
  })

  it('offers a resume instead of an undo on a paused directory', async () => {
    stubRoutes()

    // the launch path reports the skip before the provider mounts; the toast
    // folds $HOME to ~ for display, the resume still posts the raw workspace
    reportLaunchGroup(
      {
        sessionId: '01SKIPSESSION0000001',
        pid: 1,
        workspace: '/home/you/repo',
        logPath: '',
        group: { id: '', action: 'skipped', reason: 'paused', members: 0 },
      },
      '/home/you',
    )

    renderProvider()

    expect(await screen.findByText('Auto-grouping is paused for ~/repo.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument()
  })

  it('resumes a paused directory and announces the grouping it performs', async () => {
    const fetchSpy = stubRoutes({
      ['/api/settings/auto-group/resume']: () =>
        Response.json({ group: { id: 'grp_resume', action: 'created', members: 2 } }),
    })

    reportLaunchGroup(
      {
        sessionId: '01SKIPSESSION0000001',
        pid: 1,
        workspace: '/home/you/repo',
        logPath: '',
        group: { id: '', action: 'skipped', reason: 'paused', members: 0 },
      },
      '/home/you',
    )

    renderProvider()

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Resume' }))

    // the resume grouped the session, so the grouping toast replaces the skip
    expect(
      await screen.findByText('Created a group with 2 sessions from ~/repo.'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Auto-grouping is paused for ~/repo.')).not.toBeInTheDocument()
    const resumes = fetchSpy.mock.calls.filter(
      ([u, init]) => String(u) === '/api/settings/auto-group/resume' && init?.method === 'POST',
    )
    expect(resumes).toHaveLength(1)
    expect(JSON.parse(String(resumes[0]![1]?.body))).toEqual({
      workspace: '/home/you/repo',
      sessionId: '01SKIPSESSION0000001',
    })
  })

  it('announces an adopted external through a broadcast notice with undo', async () => {
    const fetchSpy = stubRoutes()

    renderProvider()

    // the shared stream opens, then swarm broadcasts the adopted external's
    // grouping: every open browser hears it, none launched the session
    const ws = await waitFor(() => {
      const socket = MockWebSocket.instances.at(-1)
      expect(socket).toBeDefined()
      return socket!
    })
    act(() => ws.open())
    // the broadcast needs no subscription: every open browser hears it
    act(() =>
      ws.message({
        type: 'notice',
        kind: 'group',
        sessionId: '01NOTICEEXT000001',
        workspace: '/home/you/repo',
        group: { id: 'grp_ext', action: 'created', members: 2 },
      }),
    )

    expect(
      await screen.findByText('Created a group with 2 sessions from ~/repo.'),
    ).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Undo' }))

    // the undo opts out of the directory pause: reverting one grouping is no
    // opt-out
    await waitFor(() => {
      const deletes = fetchSpy.mock.calls.filter(
        ([u, init]) => String(u) === '/api/groups/grp_ext?pause=0' && init?.method === 'DELETE',
      )
      expect(deletes).toHaveLength(1)
    })
  })
})
