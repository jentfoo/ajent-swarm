import { renderHook } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { useSessionActions } from './sessionActions'
import { AuthProvider } from '../providers/auth'
import { SwarmProvider } from '../providers/swarm'
import { WorkspaceProvider } from '../providers/workspace'

// The one gating rule: pin and group always, the chain entries only for a
// live steerable session, rename and chain-after only when the host presents
// them. A session missing from the listing reads live until proven otherwise.

function stubRoster(rows: unknown[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL) => {
      const path = String(url).split('?')[0]
      if (path === '/api/me')
        return Response.json({ username: 'you', home: '/home/you', via: 'cookie' })
      if (path === '/api/sessions') return Response.json(rows)
      return Response.json([])
    }),
  )
}

const SESSION = '01ACTIONS000000000'

function mount(opts?: { steering?: boolean; onChainAfter?: () => void; onRename?: () => void }) {
  return renderHook((o: typeof opts) => useSessionActions(SESSION, o ?? {}), {
    initialProps: opts,
    wrapper: ({ children }) => (
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>{children}</WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>
    ),
  })
}

describe('useSessionActions', () => {
  it('offers every verb for a live session', async () => {
    stubRoster([{ sessionId: SESSION, state: 'online' }])
    const { result } = mount()
    await vi.waitFor(() => expect(result.current.ended).toBe(false))
    expect(result.current.chainNew).toBeDefined()
    expect(result.current.chainAfter).toBeUndefined() // no host route given
    expect(result.current.rename).toBeUndefined()
    expect(result.current.pin.label).toBe('Pin')
    expect(result.current.group.label).toBe('Group…')
  })

  it('stands the chain entries down for an ended session', async () => {
    stubRoster([{ sessionId: SESSION, state: 'exited' }])
    const { result } = mount({ onChainAfter: () => {}, onRename: () => {} })
    await vi.waitFor(() => expect(result.current.ended).toBe(true))
    expect(result.current.chainNew).toBeUndefined()
    expect(result.current.chainAfter).toBeUndefined()
    expect(result.current.rename).toBeDefined()
    expect(result.current.group).toBeDefined()
  })

  it('stands the chain entries down for a steering one-shot', async () => {
    stubRoster([{ sessionId: SESSION, state: 'online' }])
    const { result } = mount({ steering: true })
    await vi.waitFor(() => expect(result.current.ended).toBe(false))
    expect(result.current.oneshot).toBe(true)
    expect(result.current.chainNew).toBeUndefined()
  })

  it('carries the long label for the chain-after picker', async () => {
    stubRoster([{ sessionId: SESSION, state: 'online' }])
    const { result } = mount({ onChainAfter: () => {} })
    await vi.waitFor(() => expect(result.current.chainAfter).toBeDefined())
    expect(result.current.chainAfter?.label).toBe('Chain after…')
    expect(result.current.chainAfter?.longLabel).toBe('Chain after this session…')
  })

  it('reads the pin state from the workspace', async () => {
    stubRoster([{ sessionId: SESSION, state: 'online' }])
    const { result } = mount()
    await vi.waitFor(() => expect(result.current.ended).toBe(false))
    expect(result.current.pinned).toBe(false)
    result.current.pin.run()
    await vi.waitFor(() => expect(result.current.pinned).toBe(true))
    expect(result.current.pin.label).toBe('Unpin')
  })
})
