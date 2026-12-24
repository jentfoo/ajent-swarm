import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import WorkspaceRoute from './WorkspaceRoute'
import { AuthProvider } from '../providers/auth'
import { SwarmProvider } from '../providers/swarm'
import { WorkspaceProvider } from '../providers/workspace'
import { MockWebSocket } from '../test/mockWebSocket'

// WorkspaceRoute renders the persisted mode at the root and a deep-linked mode
// at /focused and /tile, persisting the deep link for the next visit.

function LocationProbe() {
  const location = useLocation()
  return (
    <div>
      <span data-testid="url">{location.pathname}</span>
      <span data-testid="search">{location.search}</span>
    </div>
  )
}

describe('WorkspaceRoute', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  beforeEach(() => {
    // the layout profile persists per browser, a deep-linked mode must not
    // leak into the next test's persisted mode
    localStorage.clear()
  })

  function renderRoute(initialEntry: string) {
    vi.stubGlobal('WebSocket', MockWebSocket)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const path = String(url).split('?')[0]
        if (path === '/api/me') {
          return Response.json({ username: 'you', via: 'cookie' })
        }
        if (path === '/api/sessions' || path === '/api/attention') {
          return Response.json([])
        }
        throw new Error(`unexpected fetch ${path}`)
      }),
    )
    return render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <>
                <Routes>
                  <Route path="/" element={<WorkspaceRoute />} />
                  <Route path="/focused" element={<WorkspaceRoute mode="focused" />} />
                  <Route path="/tile" element={<WorkspaceRoute mode="tile" />} />
                </Routes>
                <LocationProbe />
              </>
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
  }

  it('renders the workspace without touching the URL', async () => {
    renderRoute('/')

    // the focused rail mounts on the persisted mode and the URL stays clean
    expect(await screen.findByLabelText('Focus queue')).toBeInTheDocument()
    expect(screen.getByTestId('url')).toHaveTextContent('/')
    expect(screen.getByTestId('search').textContent).toBe('')
  })

  it('renders a deep-linked mode', async () => {
    renderRoute('/tile')

    expect(await screen.findByText('No panes open.')).toBeVisible()
    expect(screen.getByTestId('url')).toHaveTextContent('/tile')
  })
})
