import { render, screen, waitFor } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import WorkspaceRoute from './WorkspaceRoute'
import { AuthProvider } from '../providers/auth'
import { SwarmProvider } from '../providers/swarm'
import { WorkspaceProvider } from '../providers/workspace'
import { MockWebSocket } from '../test/mockWebSocket'

// The manifest's "New session" shortcut lands on the workspace with ?new=1.
// The route hands the request to Sessions' launch panel instead of rendering
// an inert workspace, and a plain visit keeps the persisted mode untouched.

// LocationProbe shows where the router landed, so tests can read both halves
// of the handoff: the /sessions path and the param the panel opens for.
function LocationProbe(): ReactElement {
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
                  {/* the launch surface the shortcut hands over to */}
                  <Route path="/sessions" element={<div>sessions</div>} />
                </Routes>
                <LocationProbe />
              </>
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
  }

  it.each([
    ['workspace root', '/?new=1'],
    ['mode deep link', '/tile?new=1'],
  ])('hands the shortcut param to sessions (%s)', async (_name, start) => {
    renderRoute(start)

    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent('/sessions'))
    expect(screen.getByTestId('search').textContent).toBe('?new=1')
    // the handoff replaces the workspace outright, no inert frame renders first
    expect(screen.queryByLabelText('Focus queue')).not.toBeInTheDocument()
    expect(screen.queryByText('No panes open.')).not.toBeInTheDocument()
  })

  it('renders the workspace without the shortcut param', async () => {
    renderRoute('/')

    // the focused rail mounts on the persisted mode and the URL stays clean
    expect(await screen.findByLabelText('Focus queue')).toBeInTheDocument()
    expect(screen.getByTestId('url')).toHaveTextContent('/')
    expect(screen.getByTestId('search').textContent).toBe('')
  })
})
