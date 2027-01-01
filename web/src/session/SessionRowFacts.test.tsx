import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SessionRowFacts } from './SessionRowFacts'
import { AuthProvider } from '../providers/auth'
import { SwarmProvider } from '../providers/swarm'
import { WorkspaceProvider } from '../providers/workspace'
import { MockWebSocket } from '../test/mockWebSocket'
import type { AttentionRow } from '../api/types'

const SID = '01ASESSION00000000001'

function attentionRows(): AttentionRow[] {
  return [
    {
      sessionId: SID,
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

describe('SessionRowFacts', () => {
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
              { sessionId: SID, name: 'project', state: 'online', spawnedBy: 'external' },
            ]),
          )
        if (path === '/api/attention') return Promise.resolve(Response.json(attention))
        return Promise.resolve(Response.json({}))
      }),
    )
  })

  afterEach(() => {
    sockets = []
    vi.unstubAllGlobals()
  })

  function setup(
    overrides: Partial<Parameters<typeof SessionRowFacts>[0]> & { checkOff?: never } = {},
  ) {
    const props = {
      sessionId: SID,
      label: 'project',
      status: 'input',
      reason: 'allow write?',
      since: Date.now() - 5_000,
      variant: 'rail',
      ...overrides,
    } as Parameters<typeof SessionRowFacts>[0]
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <SessionRowFacts {...props} />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
  }

  it('renders the label, status and reason line', () => {
    setup()
    expect(screen.getByText('project')).toBeInTheDocument()
    expect(screen.getByText('allow write?')).toBeInTheDocument()
  })

  it('renders the workspace path beside the name', () => {
    setup({ workspace: '~/proj/alpha' })
    expect(screen.getByText(/proj\/alpha/)).toBeInTheDocument()
  })

  it('renders the chain notice instead of the reason', () => {
    setup({ chain: 'the parent finished', reason: 'allow write?' })
    expect(screen.getByText('the parent finished')).toBeInTheDocument()
    expect(screen.queryByText('allow write?')).not.toBeInTheDocument()
  })

  it('switches the class prefix per variant', () => {
    setup({ variant: 'switcher' })
    expect(document.querySelector('.switch-row, [class*="switch-"]')).not.toBeNull()
  })
})
