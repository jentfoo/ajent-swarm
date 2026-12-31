import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DraftSurfaces } from '../DraftSurfaces'
import { attachPacing } from './useQueueFollowForm'
import { AuthProvider } from '../providers/auth'
import { SwarmProvider } from '../providers/swarm'
import { WorkspaceProvider, useWorkspace } from '../providers/workspace'
import type { ModelState } from '../api/types'

// The follow-up dialog's contract with the wire: submit launches a fresh
// session into the picked directory, then chains it behind the parent with
// the start prompt as the delivered line, re-asking briefly while the fresh
// child is still attaching to the fleet.

const PARENT = '01PARENTSESSION00000A'
const CHILD = '01CHILDSESSION00000B'
const WORKSPACE = '/repo/parent'

const model = (key: string, short: string): ModelState => ({
  key,
  short,
  window: 0,
  caps: { reasoning: false, images: false, parallelToolCalls: false },
})

const REGISTRY = [model('a/sonnet', 'sonnet'), model('a/haiku', 'haiku')]

// retries still count attempts, only the real 100ms re-ask gaps shrink out
attachPacing.retryMs = 1

// DraftProbe publishes the workspace setter so a test opens the dialog like
// the context menu and settings entry do.
function DraftProbe() {
  const { setQueueDraft } = useWorkspace()
  return <button data-testid="open-draft" onClick={() => setQueueDraft({ parentId: PARENT })} />
}

describe('QueueDialog', () => {
  const bodies: { url: string; method: string; body?: string }[] = []
  let chainFails = 0
  let launchPends = false

  beforeEach(() => {
    bodies.length = 0
    chainFails = 0
    launchPends = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const raw = String(url).replace(/^https?:\/\/[^/]+/, '')
        const path = raw.split('?')[0]
        const method = init?.method ?? 'GET'
        bodies.push({ url: path, method, body: init?.body ? String(init.body) : undefined })
        if (path === '/api/me') return Response.json({ username: 'you', via: 'cookie' })
        if (path === '/api/saved-sessions') return Response.json([])
        if (path === '/api/models/options') return Response.json(REGISTRY)
        if (path === '/api/attention') return Response.json([])
        if (path === '/api/sessions' && method === 'GET')
          return Response.json([
            { sessionId: PARENT, name: 'left', state: 'online', workspace: WORKSPACE },
          ])
        if (path === '/api/sessions' && method === 'POST') {
          if (launchPends) {
            // the 202 shape: process facts ride the result, the id does not
            return Response.json(
              { pid: 4242, workspace: WORKSPACE, pending: true },
              { status: 202 },
            )
          }
          return Response.json(
            { sessionId: CHILD, pid: 4242, workspace: WORKSPACE, logPath: '/log' },
            { status: 201 },
          )
        }
        if (path === `/api/sessions/${PARENT}/entries`) {
          const entry = {
            id: '01A',
            type: 'message',
            data: {
              message: {
                role: 'assistant',
                content: [{ type: 'text', data: { text: 'old answer' } }],
              },
            },
          }
          return Response.json({ entries: [entry] })
        }
        if (path === `/api/sessions/${CHILD}/title` && method === 'POST')
          return new Response(null, { status: 204 })
        if (path === `/api/sessions/${CHILD}/stop` && method === 'POST')
          return new Response(null, { status: 204 })
        if (path === '/api/files') {
          const workspace = new URL(raw, 'http://localhost').searchParams.get('workspace')
          return Response.json({
            items: [{ path: workspace === WORKSPACE ? 'start.go' : 'wrong.go' }],
          })
        }
        if (path === `/api/sessions/${PARENT}/chain`) {
          if (chainFails > 0) {
            chainFails--
            return Response.json({ error: 'session_not_found', message: '' }, { status: 404 })
          }
          return Response.json(
            {
              id: 'chn_1',
              parentId: PARENT,
              childId: CHILD,
              childPrompt: 'pick it up',
              state: 'waiting',
              createdAt: 1,
              updatedAt: 1,
            },
            { status: 201 },
          )
        }
        throw new Error(`unexpected fetch ${method} ${path}`)
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function renderDialog() {
    render(
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>
              <DraftProbe />
              <DraftSurfaces />
            </WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
  }

  async function open() {
    // every real surface opens the draft from a listed session, so the roster
    // has loaded; wait out the listing before the prefill reads it
    await waitFor(() => {
      expect(bodies.some((b) => b.url === '/api/sessions' && b.method === 'GET')).toBe(true)
    })
    await act(async () => {}) // flush the listing into the swarm provider
    await act(async () => {
      fireEvent.click(screen.getByTestId('open-draft'))
    })
    // the editors ride the auth gate, so the dialog lands once it clears
    expect(
      await screen.findByRole('dialog', { name: 'Chain new session after left' }),
    ).toBeInTheDocument()
  }

  it('completes_start_prompt_workspace', async () => {
    const user = userEvent.setup()
    renderDialog()
    await open()

    const start = screen.getByLabelText(/Session start prompt/)
    await user.type(start, '@st')
    await screen.findByRole('listbox', { name: 'Path suggestions' })
    await user.tab()
    expect(start).toHaveValue('@start.go ')
  })

  it('requires the start prompt before any request', async () => {
    const user = userEvent.setup()
    renderDialog()
    await open()

    await user.click(screen.getByRole('button', { name: 'Chain new session' }))
    expect(screen.getByText(/start prompt the follow-up session begins with/)).toBeTruthy()
    expect(bodies.filter((b) => b.method === 'POST')).toHaveLength(0)
  })

  it('refuses an ended parent before launching anything', async () => {
    const user = userEvent.setup()
    // the roster lists the parent exited: the dialog still opens on the card
    // (its row keeps its workspace), but submit must launch nothing
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const path = String(url)
          .replace(/^https?:\/\/[^/]+/, '')
          .split('?')[0]
        const method = init?.method ?? 'GET'
        bodies.push({ url: path, method, body: init?.body ? String(init.body) : undefined })
        if (path === '/api/me') return Response.json({ username: 'you', via: 'cookie' })
        if (path === '/api/saved-sessions') return Response.json([])
        if (path === '/api/models/options') return Response.json([])
        if (path === '/api/attention') return Response.json([])
        if (path === '/api/sessions' && method === 'GET')
          return Response.json([
            { sessionId: PARENT, name: 'left', state: 'exited', workspace: WORKSPACE },
          ])
        throw new Error(`unexpected fetch ${method} ${path}`)
      }),
    )
    renderDialog()
    await open()

    await user.type(screen.getByLabelText(/Session start prompt/), 'pick it up')
    await user.click(screen.getByRole('button', { name: 'Chain new session' }))
    expect(screen.getByText(/no longer running, it cannot hand off/)).toBeTruthy()
    expect(bodies.filter((b) => b.method === 'POST')).toHaveLength(0)
  })

  it('launches then chains with the typed prompts', async () => {
    const user = userEvent.setup()
    renderDialog()
    await open()

    await user.type(screen.getByLabelText(/Final prompt for left/), '  wrap it up  ')
    await user.type(screen.getByLabelText(/Session start prompt/), 'pick it up')
    await user.type(screen.getByLabelText(/Pre-run command/), 'git status --short')

    await user.click(screen.getByRole('button', { name: 'Chain new session' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    const launch = bodies.find((b) => b.url === '/api/sessions' && b.method === 'POST')
    expect(launch).toBeDefined()
    const launchBody = JSON.parse(launch!.body!)
    expect(launchBody.mode).toBe('new')
    // the follow-up continues in the parent's directory by default
    expect(launchBody.workspace).toBe(WORKSPACE)
    expect(launchBody.model).toBeUndefined()

    const create = bodies.find((b) => b.url.endsWith('/chain'))
    expect(create).toBeDefined()
    const chainBody = JSON.parse(create!.body!)
    expect(chainBody.childId).toBe(CHILD)
    expect(chainBody.finalPrompt).toBe('wrap it up')
    expect(chainBody.childPrompt).toBe('pick it up')
    expect(chainBody.command).toBe('git status --short')
    expect(chainBody.stopParent).toBeUndefined()
    // launch lands first, the chain create names its session id
    expect(bodies.indexOf(launch!)).toBeLessThan(bodies.indexOf(create!))
  })

  it('launches the follow-up with the picked model', async () => {
    const user = userEvent.setup()
    renderDialog()
    await open()

    const select = screen.getByLabelText('Model')
    expect(select).toHaveValue('')
    // the fetched registry lists beside the default entry once it lands
    await screen.findByRole('option', { name: 'sonnet' })
    expect([...select.querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'ajent default',
      'sonnet',
      'haiku',
    ])
    await user.selectOptions(select, 'a/sonnet')

    await user.type(screen.getByLabelText(/Session start prompt/), 'pick it up')
    await user.click(screen.getByRole('button', { name: 'Chain new session' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    const launch = bodies.find((b) => b.url === '/api/sessions' && b.method === 'POST')!
    expect(JSON.parse(launch.body!).model).toBe('a/sonnet')
  })

  it('names the follow-up before the chain create', async () => {
    const user = userEvent.setup()
    renderDialog()
    await open()

    await user.type(screen.getByLabelText(/Session name/), 'review bot')
    await user.type(screen.getByLabelText(/Session start prompt/), 'pick it up')
    await user.click(screen.getByRole('button', { name: 'Chain new session' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    const rename = bodies.find((b) => b.url === `/api/sessions/${CHILD}/title`)
    expect(rename).toBeDefined()
    expect(JSON.parse(rename!.body!)).toEqual({ title: 'review bot' })
    const launch = bodies.find((b) => b.url === '/api/sessions' && b.method === 'POST')!
    const create = bodies.find((b) => b.url.endsWith('/chain'))!
    // launch hands back the id, the name lands before the chain create
    expect(bodies.indexOf(launch)).toBeLessThan(bodies.indexOf(rename!))
    expect(bodies.indexOf(rename!)).toBeLessThan(bodies.indexOf(create))
  })

  it('sends the stop-parent option when checked', async () => {
    const user = userEvent.setup()
    renderDialog()
    await open()

    await user.type(screen.getByLabelText(/Session start prompt/), 'pick it up')
    await user.click(screen.getByText('Stop the parent session once the child starts'))

    await user.click(screen.getByRole('button', { name: 'Chain new session' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    const create = bodies.find((b) => b.url.endsWith('/chain'))!
    expect(JSON.parse(create.body!).stopParent).toBe(true)
  })

  it('re-asks the chain create while the fresh child attaches', async () => {
    const user = userEvent.setup()
    chainFails = 2
    renderDialog()
    await open()

    await user.type(screen.getByLabelText(/Session start prompt/), 'pick it up')
    await user.click(screen.getByRole('button', { name: 'Chain new session' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    const creates = bodies.filter((b) => b.url.endsWith('/chain'))
    expect(creates.length).toBeGreaterThanOrEqual(3)
  })

  it('explains a still-starting follow-up without chaining', async () => {
    const user = userEvent.setup()
    launchPends = true
    renderDialog()
    await open()

    await user.type(screen.getByLabelText(/Session start prompt/), 'pick it up')
    await user.click(screen.getByRole('button', { name: 'Chain new session' }))
    await waitFor(() => {
      expect(screen.getByText(/Still starting/)).toBeTruthy()
    })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    // nothing can chain against a launch that has no session id yet
    expect(bodies.some((b) => b.url.endsWith('/chain'))).toBe(false)
    expect(bodies.some((b) => b.url.endsWith('/title'))).toBe(false)
    // the draft stays open, a second submit must not launch another child
    expect(screen.getByRole('button', { name: 'Chain new session' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Chain new session' }))
    expect(bodies.filter((b) => b.url === '/api/sessions' && b.method === 'POST').length).toBe(1)
  })

  it('surfaces a refusal after the retries run out', async () => {
    const user = userEvent.setup()
    chainFails = Number.POSITIVE_INFINITY
    renderDialog()
    await open()

    await user.type(screen.getByLabelText(/Session start prompt/), 'pick it up')
    await user.click(screen.getByRole('button', { name: 'Chain new session' }))
    await waitFor(() => {
      expect(screen.getByText(/no longer running/)).toBeTruthy()
    })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    // the refusal reads as an alert, not silent small print
    expect(screen.getByRole('alert')).toHaveTextContent(/no longer running/)
    // the launched child never chains, so the failure path stops it instead
    const stop = bodies.find((b) => b.url === `/api/sessions/${CHILD}/stop`)
    expect(stop).toBeDefined()
    expect(screen.getByText(/The new session was stopped/)).toBeTruthy()
  })
})
