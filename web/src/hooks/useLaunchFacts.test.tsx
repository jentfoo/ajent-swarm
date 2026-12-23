import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useLaunchFacts, workspaceOrder } from './useLaunchFacts'
import type { SavedSession, SessionStatus } from '../api/types'
import { SwarmProvider } from '../providers/swarm'
import { MockWebSocket } from '../test/mockWebSocket'

// The launch-facts hook under the real provider stack with fetch stubs shaped
// like the Go handlers answer: workspaces rank most recently used first,
// refused reads leave that section empty instead of throwing, and only the
// newest saved-sessions read may commit.
describe('useLaunchFacts', () => {
  let sockets: MockWebSocket[]

  beforeEach(() => {
    localStorage.clear()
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
  })

  afterEach(() => {
    sockets = []
    vi.unstubAllGlobals()
  })

  function renderFacts() {
    return renderHook(() => useLaunchFacts(), {
      wrapper: ({ children }) => <SwarmProvider>{children}</SwarmProvider>,
    })
  }

  // parkSavedReads stubs fetch with roster on /api/sessions and parks every
  // saved-sessions reply until released: abort is ignored, so a superseded
  // reply can still land late, which is what the commit guard must reject.
  function parkSavedReads(roster: () => SessionStatus[]) {
    const signals: Array<AbortSignal | null | undefined> = []
    const parked: Array<(res: Response) => void> = []
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request, init?: RequestInit) => {
        const path = String(url).split('?')[0]
        if (path === '/api/sessions') return Promise.resolve(Response.json(roster()))
        if (path === '/api/saved-sessions') {
          signals.push(init?.signal)
          return new Promise<Response>((resolve) => {
            parked.push(resolve)
          })
        }
        if (path === '/api/models/options' || path === '/api/attention') {
          return Promise.resolve(Response.json([]))
        }
        throw new Error(`unexpected fetch ${String(url)}`)
      }),
    )
    return { signals, parked }
  }

  // flush advances fake timers inside act, optionally delivering one parked
  // reply first, so the resulting state updates settle within act
  function flush(ms = 0, deliver?: () => void) {
    return act(async () => {
      deliver?.()
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  it('unions workspaces live before saved keeping first sight', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const path = String(url).split('?')[0]
        if (path === '/api/sessions') {
          return Response.json([
            { sessionId: '01A', state: 'online', workspace: '/live/one' },
            { sessionId: '01B', state: 'online', workspace: '/live/two' },
          ])
        }
        if (path === '/api/saved-sessions') {
          return Response.json([
            { id: '02A', target: '02A', workspace: '/saved/three' },
            // a saved row revisiting a live workspace must not duplicate it
            { id: '02B', target: '02B', workspace: '/live/one' },
          ])
        }
        if (path === '/api/models/options') return Response.json([])
        if (path === '/api/attention') return Response.json([])
        throw new Error(`unexpected fetch ${String(url)}`)
      }),
    )

    const { result } = renderFacts()

    await waitFor(() => expect(result.current.saved).toHaveLength(2))
    expect(result.current.workspaceOptions).toEqual(['/live/one', '/live/two', '/saved/three'])
  })

  it('survives refused listings beside live workspaces', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const path = String(url).split('?')[0]
        if (path === '/api/models/options' || path === '/api/saved-sessions') {
          return Response.json({ error: 'internal_error' }, { status: 500 })
        }
        if (path === '/api/sessions') {
          return Response.json([{ sessionId: '01A', state: 'online', workspace: '/live/one' }])
        }
        if (path === '/api/attention') return Response.json([])
        throw new Error(`unexpected fetch ${String(url)}`)
      }),
    )

    const { result } = renderFacts()

    await waitFor(() => expect(result.current.workspaceOptions).toEqual(['/live/one']))
    expect(result.current.models).toEqual([])
    expect(result.current.saved).toEqual([])
  })

  it('replaces saved rows on refresh', async () => {
    let recorded = [{ id: '02A', target: '02A', workspace: '/saved/three' }]
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const path = String(url).split('?')[0]
        if (path === '/api/saved-sessions') return Response.json(recorded)
        if (path === '/api/models/options' || path === '/api/attention') return Response.json([])
        if (path === '/api/sessions') return Response.json([])
        throw new Error(`unexpected fetch ${String(url)}`)
      }),
    )

    const { result } = renderFacts()
    await waitFor(() => expect(result.current.saved).toHaveLength(1))

    // a later recording only reaches the listing through an explicit refresh
    recorded = [{ id: '02B', target: '02B', workspace: '/saved/four' }]
    await act(async () => result.current.refreshSaved())

    expect(result.current.saved).toEqual([{ id: '02B', target: '02B', workspace: '/saved/four' }])
  })

  it('keeps saved rows over a refused refresh', async () => {
    let refuse = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const path = String(url).split('?')[0]
        if (path === '/api/saved-sessions') {
          return refuse
            ? Response.json({ error: 'internal_error' }, { status: 500 })
            : Response.json([{ id: '02A', target: '02A', workspace: '/saved/three' }])
        }
        if (path === '/api/models/options' || path === '/api/attention') return Response.json([])
        if (path === '/api/sessions') return Response.json([])
        throw new Error(`unexpected fetch ${String(url)}`)
      }),
    )

    const { result } = renderFacts()
    await waitFor(() => expect(result.current.saved).toHaveLength(1))

    refuse = true
    await act(async () => result.current.refreshSaved())

    // the stale rows stay until a later pull or remount retries the read
    expect(result.current.saved).toEqual([{ id: '02A', target: '02A', workspace: '/saved/three' }])
  })

  it('commits only the newest read', async () => {
    vi.useFakeTimers()
    try {
      let roster = [row({ sessionId: '01A' })]
      const { signals, parked } = parkSavedReads(() => roster)
      const { result } = renderFacts()
      await flush()
      expect(parked).toHaveLength(1)

      // the roster changes and re-reads while the first read is still parked
      roster = [row({ sessionId: '01A' }), row({ sessionId: '01B' })]
      await flush(2_000)
      expect(parked).toHaveLength(2)
      // the superseded read is aborted outright and never commits over it
      expect(signals[0]?.aborted).toBe(true)

      // the newest reply lands first and commits
      const fresh = [savedRow({ id: '02B', target: '02B', workspace: '/new' })]
      await flush(0, () => parked[1](Response.json(fresh)))
      expect(result.current.saved).toEqual(fresh)

      // the stale reply landing late never overwrites the newer listing
      const stale = [savedRow({ id: '02A', target: '02A', workspace: '/old' })]
      await flush(0, () => parked[0](Response.json(stale)))
      expect(result.current.saved).toEqual(fresh)
    } finally {
      vi.useRealTimers()
    }
  })

  it('refresh supersedes a parked read', async () => {
    vi.useFakeTimers()
    try {
      const { signals, parked } = parkSavedReads(() => [row({ sessionId: '01A' })])
      const { result } = renderFacts()
      await flush()
      expect(parked).toHaveLength(1)

      // pull-to-refresh re-reads in place without awaiting the parked read
      await flush(0, () => void result.current.refreshSaved())
      expect(parked).toHaveLength(2)
      expect(signals[0]?.aborted).toBe(true)

      // the refresh reply commits, the stale membership reply never does
      const fresh = [savedRow({ id: '02B', target: '02B', workspace: '/new' })]
      await flush(0, () => parked[1](Response.json(fresh)))
      expect(result.current.saved).toEqual(fresh)

      const stale = [savedRow({ id: '02A', target: '02A', workspace: '/old' })]
      await flush(0, () => parked[0](Response.json(stale)))
      expect(result.current.saved).toEqual(fresh)
    } finally {
      vi.useRealTimers()
    }
  })

  it('older reply dropped after refusal', async () => {
    vi.useFakeTimers()
    try {
      let roster = [row({ sessionId: '01A' })]
      const { parked } = parkSavedReads(() => roster)
      const { result } = renderFacts()
      await flush()
      expect(parked).toHaveLength(1)

      roster = [row({ sessionId: '01A' }), row({ sessionId: '01B' })]
      await flush(2_000)
      expect(parked).toHaveLength(2)

      // the newest read refuses, then the older successful reply lands late:
      // the listing stays empty rather than reviving the pre-change rows
      await flush(0, () => parked[1](Response.json({ error: 'internal_error' }, { status: 500 })))
      const stale = [savedRow({ id: '02A', target: '02A', workspace: '/old' })]
      await flush(0, () => parked[0](Response.json(stale)))
      expect(result.current.saved).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('re-reads the listing only on live membership changes', async () => {
    vi.useFakeTimers()
    try {
      let roster: SessionStatus[] = [row({ sessionId: '01A' })]
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string | URL) => {
          const path = String(url).split('?')[0]
          if (path === '/api/sessions') return Response.json(roster)
          if (path === '/api/saved-sessions') return Response.json([])
          if (path === '/api/models/options' || path === '/api/attention') return Response.json([])
          throw new Error(`unexpected fetch ${String(url)}`)
        }),
      )

      renderFacts()
      const savedCalls = () =>
        (fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
          (args: unknown[]) => String(args[0]).split('?')[0] === '/api/saved-sessions',
        ).length

      await flush()
      expect(savedCalls()).toBe(1)

      // a poll that only refreshes facts re-serves the cache
      await flush(2_000)
      expect(savedCalls()).toBe(1)

      // an exit or launch changes membership and lands one re-read
      roster = [row({ sessionId: '01A', state: 'exited' }), row({ sessionId: '01B' })]
      await flush(2_000)
      expect(savedCalls()).toBe(2)

      await flush(2_000)
      expect(savedCalls()).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

// row builds one roster entry with the required wire facts filled in.
function row(over: Partial<SessionStatus>): SessionStatus {
  return {
    sessionId: '01A',
    state: 'online',
    seatHeld: false,
    seatOurs: false,
    running: false,
    idle: true,
    queued: 0,
    openInteractions: 0,
    spawnedBy: 'swarm',
    ...over,
  }
}

// savedRow builds one recorded listing row, updated-first by construction.
function savedRow(over: Partial<SavedSession>): SavedSession {
  return {
    id: '02A',
    target: '02A',
    workspace: '/saved/three',
    updatedMs: 0,
    messages: 0,
    blocked: false,
    live: false,
    ...over,
  }
}

describe('workspaceOrder', () => {
  it('orders by last turn end not session id', () => {
    const options = workspaceOrder(
      [
        row({ sessionId: '01A', workspace: '/a', lastTurnEnd: 100 }),
        row({ sessionId: '01Z', workspace: '/z', lastTurnEnd: 200 }),
      ],
      [],
    )

    expect(options).toEqual(['/z', '/a'])
  })

  it('lifts a live workspace above its stale cached recording', () => {
    const options = workspaceOrder(
      [row({ sessionId: '01A', workspace: '/live', lastTurnEnd: 900 })],
      [
        savedRow({ id: '02B', target: '02B', workspace: '/saved', updatedMs: 800 }),
        savedRow({ id: '01A', target: '01A', workspace: '/live', updatedMs: 500, live: true }),
      ],
    )

    expect(options).toEqual(['/live', '/saved'])
  })

  it('orders an ended row by exit over older recordings', () => {
    const options = workspaceOrder(
      [
        row({
          sessionId: '01A',
          state: 'exited',
          workspace: '/ended',
          exitedAt: 850,
          lastTurnEnd: 800,
        }),
      ],
      [savedRow({ id: '02B', target: '02B', workspace: '/disk', updatedMs: 900 })],
    )

    expect(options).toEqual(['/disk', '/ended'])
  })

  it('ties unknown times out by path after every known one', () => {
    const options = workspaceOrder(
      [row({ sessionId: '01Z', workspace: '/z' }), row({ sessionId: '01A', workspace: '/a' })],
      [savedRow({ id: '02B', target: '02B', workspace: '/m', updatedMs: 5 })],
    )

    expect(options).toEqual(['/m', '/a', '/z'])
  })
})
