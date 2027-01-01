import { describe, expect, it, vi } from 'vitest'

import {
  atMenuKey,
  clampedSelection,
  fetchFiles,
  fetchRecallLines,
  sessionSource,
  workspaceSource,
} from './promptSource'

describe('sessionSource', () => {
  it('wraps a live session id', () => {
    expect(sessionSource('01A')).toEqual({ kind: 'session', sessionId: '01A' })
  })

  it('stays undefined for an unset one', () => {
    expect(sessionSource('')).toBeUndefined()
  })
})

describe('workspaceSource', () => {
  it('trims the path', () => {
    expect(workspaceSource('  ~/proj ')).toEqual({ kind: 'workspace', workspace: '~/proj' })
  })

  it('stays undefined for a blank one', () => {
    expect(workspaceSource('   ')).toBeUndefined()
  })
})

describe('atMenuKey', () => {
  it('names one menu identity from source and token', () => {
    expect(atMenuKey('composer', 'src')).toBe('composer\u0000src')
    expect(atMenuKey('composer', 'src')).toBe(atMenuKey('composer', 'src'))
    expect(atMenuKey('composer', 'src')).not.toBe(atMenuKey('recall', 'src'))
  })
})

describe('clampedSelection', () => {
  it('keeps a selection that still fits', () => {
    expect(clampedSelection({ start: 2, end: 5 }, 10)).toEqual({ start: 2, end: 5 })
  })

  it('pulls the ends inside the shrunk text', () => {
    expect(clampedSelection({ start: 8, end: 12 }, 6)).toEqual({ start: 6, end: 6 })
    expect(clampedSelection({ start: 1, end: 12 }, 6)).toEqual({ start: 1, end: 6 })
  })

  it('never orders the ends backwards', () => {
    expect(clampedSelection({ start: 5, end: 2 }, 10)).toEqual({ start: 5, end: 5 })
  })
})

describe('fetchFiles', () => {
  it('asks the live session for a session source', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ items: [{ label: 'a.txt', kind: 'file' }] }))),
    )
    const items = await fetchFiles('01A', undefined, 'qu', new AbortController().signal)
    const called = String(vi.mocked(fetch).mock.calls[0][0])
    expect(called).toContain('/api/sessions/01A/files')
    expect(items).toEqual([{ label: 'a.txt', kind: 'file' }])
    vi.unstubAllGlobals()
  })

  it('asks completions for a workspace source', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ items: [] }))),
    )
    await fetchFiles(undefined, '~/proj', 'qu', new AbortController().signal)
    const called = String(vi.mocked(fetch).mock.calls[0][0])
    expect(called).toContain('/api/files?workspace=')
    vi.unstubAllGlobals()
  })
})

describe('fetchRecallLines', () => {
  it('maps the rows to their text', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ items: [{ text: 'one' }, { text: 'two' }] }))),
    )
    const lines = await fetchRecallLines(undefined, '~/proj', new AbortController().signal)
    expect(lines).toEqual(['one', 'two'])
    const called = String(vi.mocked(fetch).mock.calls[0][0])
    expect(called).toContain('/api/recall-lines?workspace=')
    vi.unstubAllGlobals()
  })
})
