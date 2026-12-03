import { act, renderHook, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { defaultChildPrompt, useChainForm } from './useChainForm'
import type { Chain } from '../api/types'
import { AuthProvider } from '../providers/auth'
import { SwarmProvider } from '../providers/swarm'
import { WorkspaceProvider } from '../providers/workspace'

// The shared chain form model: the default continuation stands in for an
// empty prompt, edits carry the existing record, and the submit sends the
// effective prompt beside the optional pre-delivery command.

const PARENT = '01PARENTSESSION00000A'
const CHILD = '01CHILDSESSION00000B'

describe('chain form helpers', () => {
  it('names the default continuation after the parent', () => {
    expect(defaultChildPrompt('Refactor')).toBe('Continue from where Refactor left off.')
  })
})

describe('useChainForm', () => {
  const bodies: { url: string; body?: string }[] = []

  beforeEach(() => {
    bodies.length = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const path = String(url).split('?')[0]
        bodies.push({ url: path, body: init?.body ? String(init.body) : undefined })
        if (path === '/api/me') return Response.json({ username: 'you', via: 'cookie' })
        if (path === '/api/sessions')
          return Response.json([
            { sessionId: PARENT, name: 'source', state: 'online' },
            { sessionId: CHILD, name: 'target', state: 'online' },
          ])
        if (path === '/api/attention') return Response.json([])
        if (path === `/api/sessions/${PARENT}/chain`)
          return Response.json(
            { id: 'chn_1', parentId: PARENT, childId: CHILD, childPrompt: 'x', state: 'waiting' },
            { status: 201 },
          )
        if (path === '/api/chains/chn_9') return Response.json({ ok: true })
        throw new Error(`unexpected fetch ${path}`)
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function mount(draft: { parentId: string; childId: string; chain?: Chain } | null) {
    const onDone = vi.fn()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <MemoryRouter>
        <AuthProvider>
          <SwarmProvider>
            <WorkspaceProvider>{children}</WorkspaceProvider>
          </SwarmProvider>
        </AuthProvider>
      </MemoryRouter>
    )
    const form = renderHook((next: typeof draft = draft) => useChainForm(next, onDone), {
      wrapper,
    })
    return { form, onDone }
  }

  it('resets fields per draft and tracks edits', async () => {
    const { form } = mount({ parentId: PARENT, childId: CHILD })
    act(() => form.result.current.setFinalPrompt('summarize'))
    await waitFor(() => {
      expect(form.result.current.parentName).toBe('source')
    })
    expect(form.result.current.dirty).toBe(true)

    act(() => form.result.current.setChildPrompt('typed'))
    expect(form.result.current.dirty).toBe(true)
    expect(form.result.current.effectivePrompt).toBe('typed')

    // a fresh draft resets the fields
    form.rerender({ parentId: CHILD, childId: PARENT })
    await waitFor(() => {
      expect(form.result.current.childPrompt).toBe('')
    })
    expect(form.result.current.effectivePrompt).toBe('Continue from where target left off.')
    expect(form.result.current.finalPrompt).toBe('')
  })

  it('sends the command beside the prompts', async () => {
    const { form } = mount({ parentId: PARENT, childId: CHILD })
    await waitFor(() => {
      expect(form.result.current.parentName).toBe('source')
    })
    act(() => form.result.current.setCommand('  git status --short  '))
    await act(async () => {
      await form.result.current.submit()
    })
    expect(form.result.current.error).toBe('')
    const create = bodies.find((b) => b.url === `/api/sessions/${PARENT}/chain`)
    expect(JSON.parse(create!.body!)).toMatchObject({
      childId: CHILD,
      command: 'git status --short',
    })
  })

  it('omits an empty command from the request', async () => {
    const { form } = mount({ parentId: PARENT, childId: CHILD })
    await waitFor(() => {
      expect(form.result.current.parentName).toBe('source')
    })
    await act(async () => {
      await form.result.current.submit()
    })
    const create = bodies.find((b) => b.url === `/api/sessions/${PARENT}/chain`)
    expect(create).toBeDefined()
    expect(JSON.parse(create!.body!)).toMatchObject({
      childId: CHILD,
      childPrompt: 'Continue from where source left off.',
    })
    expect(JSON.parse(create!.body!).command).toBeUndefined()
  })

  it('sends the stop-parent option when checked', async () => {
    const { form } = mount({ parentId: PARENT, childId: CHILD })
    await waitFor(() => {
      expect(form.result.current.parentName).toBe('source')
    })
    act(() => form.result.current.setStopParent(true))
    expect(form.result.current.dirty).toBe(true)
    await act(async () => {
      await form.result.current.submit()
    })
    expect(form.result.current.error).toBe('')
    const create = bodies.find((b) => b.url === `/api/sessions/${PARENT}/chain`)
    expect(JSON.parse(create!.body!).stopParent).toBe(true)
  })

  it('omits the stop-parent option when unchecked', async () => {
    const { form } = mount({ parentId: PARENT, childId: CHILD })
    await waitFor(() => {
      expect(form.result.current.parentName).toBe('source')
    })
    await act(async () => {
      await form.result.current.submit()
    })
    const create = bodies.find((b) => b.url === `/api/sessions/${PARENT}/chain`)
    expect(JSON.parse(create!.body!).stopParent).toBeUndefined()
  })

  it('prefills edits from the record', async () => {
    const existing: Chain = {
      id: 'chn_9',
      parentId: PARENT,
      childId: CHILD,
      finalPrompt: 'wrap up',
      childPrompt: 'first draft',
      command: 'git status --short',
      stopParent: true,
      state: 'waiting',
      createdAt: 1,
      updatedAt: 1,
    }
    const { form, onDone } = mount({ parentId: PARENT, childId: CHILD, chain: existing })
    await waitFor(() => {
      expect(form.result.current.childPrompt).toBe('first draft')
    })
    expect(form.result.current.editing).toBe(true)
    expect(form.result.current.dirty).toBe(false)
    expect(form.result.current.command).toBe('git status --short')
    expect(form.result.current.stopParent).toBe(true)

    let done: Promise<void> = Promise.resolve()
    await act(async () => {
      done = form.result.current.submit()
      await done
    })
    expect(onDone).toHaveBeenCalledTimes(1)
    const patch = bodies.find((b) => b.url === '/api/chains/chn_9')
    expect(patch?.body).toContain('"childPrompt":"first draft"')
    expect(patch?.body).toContain('"command":"git status --short"')
    expect(patch?.body).toContain('"stopParent":true')
  })

  it('sends the default line when the prompt stays empty', async () => {
    const { form, onDone } = mount({ parentId: PARENT, childId: CHILD })
    await waitFor(() => {
      expect(form.result.current.parentName).toBe('source')
    })
    await act(async () => {
      await form.result.current.submit()
    })
    expect(onDone).toHaveBeenCalledTimes(1)
    const create = bodies.find((b) => b.url === `/api/sessions/${PARENT}/chain`)
    expect(create).toBeDefined()
    expect(JSON.parse(create!.body!)).toMatchObject({
      childId: CHILD,
      childPrompt: 'Continue from where source left off.',
    })
  })

  it('keeps a running final prompt immutable on edit', async () => {
    const existing: Chain = {
      id: 'chn_9',
      parentId: PARENT,
      childId: CHILD,
      finalPrompt: 'wrap up',
      childPrompt: 'first draft',
      state: 'final',
      createdAt: 1,
      updatedAt: 1,
    }
    const { form } = mount({ parentId: PARENT, childId: CHILD, chain: existing })
    await waitFor(() => {
      expect(form.result.current.finalRunning).toBe(true)
    })
    expect(form.result.current.finalPrompt).toBe('wrap up')

    act(() => form.result.current.setChildPrompt('edited'))
    await act(async () => {
      await form.result.current.submit()
    })
    const patch = bodies.find((b) => b.url === '/api/chains/chn_9')
    expect(JSON.parse(patch!.body!)).toMatchObject({
      finalPrompt: 'wrap up',
      childPrompt: 'edited',
    })
  })
})
