import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useSessionCompose } from './useSessionCompose'
import { resetDrafts } from './draftStore'
import { SwarmProvider } from '../providers/swarm'
import { MockWebSocket } from '../test/mockWebSocket'

// The compose hook over the real stream client and fetch wrapper: draft
// persistence, recall-to-edit with its prefill notice, the composer's prompt
// recall source, and the disabled state a holding dialog or unreachable
// session forces onto the composer.

const VIEW = '01COMPOSETEST0001'

// messageEntry builds one committed user or assistant text entry.
function messageEntry(id: string, parent: string | undefined, role: string, text: string) {
  const e: Record<string, unknown> = { id, type: 'message', ts: 1 }
  if (parent !== undefined) e.parentId = parent
  e.data = JSON.parse(
    `{"message":{"role":"${role}","content":[{"type":"text","data":{"text":${JSON.stringify(text)}}}]}}`,
  )
  return e
}

class FetchRouter {
  handler = vi.fn((url: string | URL, init?: RequestInit): Response => {
    const key = String(url)
      .replace(/^https?:\/\/[^/]+/, '')
      .split('?')[0]
    const respond = this.routes.get(key)
    if (!respond) throw new Error(`unexpected fetch ${String(url)}`)
    return respond(init)
  })

  private routes = new Map<string, (init?: RequestInit) => Response>()

  on(url: string, respond: (init?: RequestInit) => Response): this {
    this.routes.set(url, respond)
    return this
  }
}

function snapshotFor(sessionId: string, overrides: Record<string, unknown> = {}) {
  return {
    session: { id: sessionId },
    workspace: '/home/you/project',
    cwd: '/home/you/project',
    head: '',
    model: {
      key: 'anthropic/claude-sonnet',
      short: 'sonnet',
      window: 200_000,
      caps: { reasoning: true, images: false, parallelToolCalls: true },
    },
    permission: 'auto',
    tools: [],
    usage: {
      turns: 0,
      total: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
      child: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
      estimatedTurns: 0,
    },
    context: { used: 1000, window: 200_000, reserve: 20_000, compact: 150_000, estimated: false },
    running: false,
    idle: true,
    spinning: false,
    queued: 0,
    queuedRows: [],
    activity: [],
    status: { segments: [] },
    seat: { held: false, yours: false },
    ...overrides,
  }
}

describe('useSessionCompose', () => {
  let fetcher: FetchRouter
  const sockets: MockWebSocket[] = []

  beforeEach(() => {
    localStorage.clear()
    resetDrafts() // drafts persist by session, so tests start from a clean slate
    vi.stubGlobal(
      'WebSocket',
      class extends MockWebSocket {
        constructor(url: string) {
          super(url)
          sockets.push(this)
        }
      },
    )
    fetcher = new FetchRouter()
    // the provider's discovery polls ride along, only /recall answers matter
    fetcher
      .on('/api/sessions', () => Response.json([]))
      .on('/api/attention', () => Response.json([]))
      // submits acknowledge the session's turn server-side
      .on('/api/attention/ack', () => new Response(null, { status: 204 }))
      .on(`/api/sessions/${VIEW}/recall-lines`, () => Response.json({ items: [] }))
    vi.stubGlobal('fetch', fetcher.handler)
  })

  afterEach(() => {
    sockets.length = 0
    vi.unstubAllGlobals()
  })

  function renderCompose(sessionId: string) {
    return renderHook(() => useSessionCompose(sessionId), {
      wrapper: ({ children }) => <SwarmProvider>{children}</SwarmProvider>,
    })
  }

  async function openSocket(): Promise<MockWebSocket> {
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0))
    const ws = sockets.at(-1)!
    act(() => ws.open())
    return ws
  }

  it('starts disabled while connecting and enables when live', async () => {
    const { result } = renderCompose(VIEW)
    expect(result.current.composerDisabled).toBe(true)
    // the placeholder matches the phase banner above instead of claiming a
    // lost session while the socket is merely coming up
    expect(result.current.disabledReason).toBe('Connecting to the session stream…')
    expect(result.current.dialogs).toEqual([])

    const ws = await openSocket()
    act(() => {
      ws.message({ type: 'init', sessionId: VIEW, state: snapshotFor(VIEW), entries: [] })
    })
    await waitFor(() => expect(result.current.composerDisabled).toBe(false))
  })

  it('explains an interruption while resyncing, matching the banner', async () => {
    const { result } = renderCompose(VIEW)
    const ws = await openSocket()
    act(() => {
      ws.message({ type: 'init', sessionId: VIEW, state: snapshotFor(VIEW), entries: [] })
    })
    await waitFor(() => expect(result.current.composerDisabled).toBe(false))

    // a dropped child holds state and resnapshots: the copy follows the
    // banner instead of reading as unreachable (a lost session still does)
    act(() => {
      ws.message({ type: 'child', sessionId: VIEW, state: 'reconnecting', detail: 'dropped' })
    })
    expect(result.current.disabledReason).toBe('Connection was interrupted; resnapshotting…')
  })

  it('disables the composer while a dialog holds input', async () => {
    const { result } = renderCompose(VIEW)
    const ws = await openSocket()
    act(() => {
      ws.message({
        type: 'init',
        sessionId: VIEW,
        state: snapshotFor(VIEW, {
          interactions: [
            { id: 42, kind: 'pick', prompt: 'Allow write access?', options: ['allow', 'deny'] },
          ],
        }),
        entries: [],
      })
    })

    await waitFor(() => expect(result.current.dialogs).toHaveLength(1))
    expect(result.current.composerDisabled).toBe(true)
    expect(result.current.disabledReason).toBe('A dialog needs an answer before prompts can send.')
  })

  it('names the ended reason over a dialog the run left behind', async () => {
    const { result } = renderCompose(VIEW)
    const ws = await openSocket()
    act(() => {
      ws.message({
        type: 'init',
        sessionId: VIEW,
        state: snapshotFor(VIEW, {
          interactions: [
            { id: 42, kind: 'pick', prompt: 'Allow write access?', options: ['allow', 'deny'] },
          ],
        }),
        entries: [],
      })
    })
    await waitFor(() => expect(result.current.dialogs).toHaveLength(1))

    // the run dies mid-dialog: the placeholder follows the ended banner
    // instead of claiming an answer that can never arrive
    act(() => {
      ws.message({
        type: 'event',
        sessionId: VIEW,
        event: { event: 'session.exit', seq: 1, data: { reason: 'sigterm' } },
      })
    })
    expect(result.current.composerDisabled).toBe(true)
    expect(result.current.disabledReason).toBe('Session ended: sigterm.')
    // the dialog set stays visible as the dock's read-only context
    expect(result.current.dialogs).toHaveLength(1)
  })

  it('names an ended run without a reason or dialogs', async () => {
    const { result } = renderCompose(VIEW)
    const ws = await openSocket()
    act(() => {
      ws.message({ type: 'init', sessionId: VIEW, state: snapshotFor(VIEW), entries: [] })
      ws.message({ type: 'child', sessionId: VIEW, state: 'exited' })
    })

    await waitFor(() => expect(result.current.composerDisabled).toBe(true))
    expect(result.current.disabledReason).toBe('Session ended.')
  })

  it('names a recorded exit on a deep link without a stream', async () => {
    fetcher.on('/api/sessions', () =>
      Response.json([
        {
          sessionId: VIEW,
          state: 'exited',
          detail: 'exit status 1',
          seatHeld: false,
          seatOurs: false,
          running: false,
          idle: true,
          openInteractions: 0,
          spawnedBy: 'swarm',
        },
      ]),
    )
    const { result } = renderCompose(VIEW)
    await openSocket() // opened but silent: an ended session serves no stream

    // the roster row carries the ended story the connecting stream never will
    await waitFor(() => expect(result.current.disabledReason).toBe('Session ended: exit status 1.'))
    expect(result.current.composerDisabled).toBe(true)
  })

  it('recalls a queued prompt above an existing draft with a notice', async () => {
    fetcher.on(`/api/sessions/${VIEW}/recall`, () =>
      Response.json({ id: 'q1', text: 'recalled prompt' }),
    )
    const { result } = renderCompose(VIEW)
    const ws = await openSocket()
    act(() => {
      ws.message({ type: 'init', sessionId: VIEW, state: snapshotFor(VIEW), entries: [] })
    })
    await waitFor(() => expect(result.current.composerDisabled).toBe(false))

    act(() => result.current.setDraft('my draft'))
    await act(async () => {
      await result.current.recallToEdit()
    })

    // the popped row merges above the draft, announced like every prefill
    expect(result.current.draft).toBe('recalled prompt\nmy draft')
    expect(result.current.toasts.some((t) => t.text === 'Placed above your existing draft.')).toBe(
      true,
    )
  })

  it('recallParked pops the named parked row above an existing draft', async () => {
    let asked: unknown
    fetcher.on(`/api/sessions/${VIEW}/queue/recall`, (init) => {
      asked = JSON.parse(String(init?.body ?? '{}'))
      return Response.json({ queued: true, line: 'parked prompt', pendingId: 'p1' })
    })
    const { result } = renderCompose(VIEW)
    const ws = await openSocket()
    act(() => {
      ws.message({ type: 'init', sessionId: VIEW, state: snapshotFor(VIEW), entries: [] })
    })
    await waitFor(() => expect(result.current.composerDisabled).toBe(false))

    act(() => result.current.setDraft('my draft'))
    await act(async () => {
      await result.current.recallParked('p1')
    })

    // the row id rides the request so the named park pops, never the newest
    expect(asked).toEqual({ pendingId: 'p1' })
    expect(result.current.draft).toBe('parked prompt\nmy draft')
  })

  it('a parked recall naming nothing leaves the draft alone', async () => {
    fetcher.on(`/api/sessions/${VIEW}/queue/recall`, () => Response.json({ queued: false }))
    const { result } = renderCompose(VIEW)
    const ws = await openSocket()
    act(() => {
      ws.message({ type: 'init', sessionId: VIEW, state: snapshotFor(VIEW), entries: [] })
    })
    await waitFor(() => expect(result.current.composerDisabled).toBe(false))

    act(() => result.current.setDraft('my draft'))
    await act(async () => {
      await result.current.recallParked('gone')
    })

    // the row left or never landed: no prefill, no toast
    expect(result.current.draft).toBe('my draft')
    expect(result.current.toasts).toEqual([])
  })

  it('accepts a search match above an existing draft with a notice', async () => {
    const { result } = renderCompose(VIEW)
    const ws = await openSocket()
    act(() => {
      ws.message({ type: 'init', sessionId: VIEW, state: snapshotFor(VIEW), entries: [] })
    })
    await waitFor(() => expect(result.current.composerDisabled).toBe(false))

    let landed = ''
    act(() => result.current.setDraft('my draft'))
    act(() => {
      landed = result.current.recall.accept('match text', 'my draft')
    })

    // the match rides above, the same rule a rewind prefill takes, and the
    // returned draft tells the caller where its caret belongs
    expect(landed).toBe('match text\nmy draft')
    expect(result.current.draft).toBe('match text\nmy draft')
    expect(result.current.toasts.some((t) => t.text === 'Placed above your existing draft.')).toBe(
      true,
    )
  })

  it('an empty draft takes a search match whole without a notice', async () => {
    const { result } = renderCompose(VIEW)
    const ws = await openSocket()
    act(() => {
      ws.message({ type: 'init', sessionId: VIEW, state: snapshotFor(VIEW), entries: [] })
    })
    await waitFor(() => expect(result.current.composerDisabled).toBe(false))

    let landed = ''
    act(() => {
      landed = result.current.recall.accept('match text', '')
    })

    expect(landed).toBe('match text')
    expect(result.current.draft).toBe('match text')
    expect(result.current.toasts).toEqual([])
  })

  it('recall items list committed prompts newest first', async () => {
    const { result } = renderCompose(VIEW)
    const ws = await openSocket()
    act(() => {
      ws.message({
        type: 'init',
        sessionId: VIEW,
        state: snapshotFor(VIEW, { head: '01H3' }),
        entries: [
          messageEntry('01H1', undefined, 'user', 'first prompt'),
          messageEntry('01H2', '01H1', 'assistant', 'answering'),
          messageEntry('01H3', '01H2', 'user', 'second prompt'),
        ],
      })
    })

    await waitFor(() =>
      expect(result.current.recall.items).toEqual(['second prompt', 'first prompt']),
    )
  })

  it('holds the items reference across promptless commits', async () => {
    const { result } = renderCompose(VIEW)
    const ws = await openSocket()
    act(() => {
      ws.message({
        type: 'init',
        sessionId: VIEW,
        state: snapshotFor(VIEW, { head: '01H1' }),
        entries: [messageEntry('01H1', undefined, 'user', 'first prompt')],
      })
    })

    await waitFor(() => expect(result.current.recall.items).toEqual(['first prompt']))
    const before = result.current.recall.items

    // a streaming turn commits constantly without joining a prompt: the merged
    // list keeps its reference so an open search holds its cursor instead of
    // restarting at the newest hit on every commit
    act(() => {
      ws.message({
        type: 'event',
        sessionId: VIEW,
        event: {
          event: 'entry.append',
          seq: 2,
          data: { entry: messageEntry('01H2', '01H1', 'assistant', 'answering') },
        },
      })
    })
    expect(result.current.recall.items).toBe(before)
  })

  it('joins a committed prompt with fresh items', async () => {
    const { result } = renderCompose(VIEW)
    const ws = await openSocket()
    act(() => {
      ws.message({
        type: 'init',
        sessionId: VIEW,
        state: snapshotFor(VIEW, { head: '01H1' }),
        entries: [messageEntry('01H1', undefined, 'user', 'first prompt')],
      })
    })

    await waitFor(() => expect(result.current.recall.items).toEqual(['first prompt']))
    const before = result.current.recall.items

    act(() => {
      ws.message({
        type: 'event',
        sessionId: VIEW,
        event: {
          event: 'entry.append',
          seq: 2,
          data: { entry: messageEntry('01H2', '01H1', 'user', 'second prompt') },
        },
      })
    })

    // new content moves the reference, so an open search refilters and
    // restarts at the newest hit like any query change
    expect(result.current.recall.items).not.toBe(before)
    expect(result.current.recall.items).toEqual(['second prompt', 'first prompt'])
  })

  it('a mirror refresh keeps identical rows on one reference', async () => {
    let reads = 0
    fetcher.on(`/api/sessions/${VIEW}/recall-lines`, () => {
      reads += 1
      return Response.json({
        items: [{ id: 7, text: 'mirror row', createdAt: '2026-01-02T00:00:00Z' }],
      })
    })
    const { result } = renderCompose(VIEW)
    const ws = await openSocket()
    act(() => {
      ws.message({ type: 'init', sessionId: VIEW, state: snapshotFor(VIEW), entries: [] })
    })

    await waitFor(() => expect(result.current.recall.items).toEqual(['mirror row']))
    const before = result.current.recall.items
    await act(async () => {
      result.current.recall.refresh()
    })
    await waitFor(() => expect(reads).toBe(2))

    // identical rows re-served keep the reference, so a refresh landing under
    // an open search never restarts it on its own
    expect(result.current.recall.items).toBe(before)
  })

  it('merges the workspace mirror under one ordering', async () => {
    fetcher.on(`/api/sessions/${VIEW}/recall-lines`, () =>
      Response.json({
        items: [
          // submitted from another session in the same workspace, later than
          // anything this transcript holds (its entries carry ts 1)
          { id: 7, text: 'from the terminal', createdAt: '2026-01-02T00:00:00Z' },
          { id: 6, text: 'second prompt', createdAt: '2026-01-01T00:00:00Z' }, // duplicate
          { id: 5, text: '', createdAt: '2026-01-01T00:00:00Z' }, // withheld row
        ],
      }),
    )
    const { result } = renderCompose(VIEW)
    const ws = await openSocket()
    act(() => {
      ws.message({
        type: 'init',
        sessionId: VIEW,
        state: snapshotFor(VIEW, { head: '01H3' }),
        entries: [
          messageEntry('01H1', undefined, 'user', 'first prompt'),
          messageEntry('01H2', '01H1', 'assistant', 'answering'),
          messageEntry('01H3', '01H2', 'user', 'second prompt'),
        ],
      })
    })

    await waitFor(() => expect(result.current.recall.items).toContain('from the terminal'))
    expect(result.current.recall.items).toEqual([
      'from the terminal',
      'second prompt', // the mirror's copy folds into the newer local position
      'first prompt',
    ])
  })

  it('a failed mirror read leaves the local source serving', async () => {
    fetcher.on(`/api/sessions/${VIEW}/recall-lines`, () =>
      Response.json({ error: 'internal_error' }, { status: 500 }),
    )
    const { result } = renderCompose(VIEW)
    const ws = await openSocket()
    act(() => {
      ws.message({
        type: 'init',
        sessionId: VIEW,
        state: snapshotFor(VIEW, { head: '01H1' }),
        entries: [messageEntry('01H1', undefined, 'user', 'only local')],
      })
    })

    await waitFor(() => expect(result.current.recall.items).toEqual(['only local']))
  })

  it('toasts the refusal when recall fails', async () => {
    fetcher.on(`/api/sessions/${VIEW}/recall`, () =>
      Response.json({ error: 'unavailable', message: 'a dialog holds input' }, { status: 409 }),
    )
    const { result } = renderCompose(VIEW)
    const ws = await openSocket()
    act(() => {
      ws.message({ type: 'init', sessionId: VIEW, state: snapshotFor(VIEW), entries: [] })
    })

    await act(async () => {
      await result.current.recallToEdit()
    })

    expect(result.current.toasts).toEqual([{ id: 1, text: 'a dialog holds input', level: 'error' }])
    // nothing reached the composer
    expect(result.current.draft).toBe('')
  })
})
