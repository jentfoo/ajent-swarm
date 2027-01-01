import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetFleetOptionsForTest, useModelOptions, useToolOptions } from './fleetOptions'

const MODELS = [
  { key: 'claude-x', short: 'cx', window: 200000, caps: { input: true } },
  { key: 'gpt-y', short: 'gy', window: 128000, caps: {} },
]

const TOOLS = [{ name: 'read' }, { name: 'write' }]

describe('fleetOptions', () => {
  beforeEach(() => {
    resetFleetOptionsForTest()
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request) => {
        const path = String(url).split('?')[0]
        if (path === '/api/models/options') return Promise.resolve(Response.json(MODELS))
        if (path === '/api/tools/options') return Promise.resolve(Response.json(TOOLS))
        return Promise.resolve(Response.json({}))
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('fetches the shared listings once per page load', async () => {
    const model = renderHook(() => useModelOptions())
    await waitFor(() => expect(model.result.current.loaded).toBe(true))
    expect(model.result.current.models.map((m) => m.key)).toEqual(['claude-x', 'gpt-y'])

    const tool = renderHook(() => useToolOptions())
    await waitFor(() => expect(tool.result.current.loaded).toBe(true))
    expect(tool.result.current.tools.map((t) => t.name)).toEqual(['read', 'write'])

    // a second reader starts from the cached rows while its refresh re-lands
    const second = renderHook(() => useModelOptions())
    expect(second.result.current.models).toHaveLength(2)
    expect(second.result.current.loaded).toBe(true)
  })

  it('starts unloaded with empty rows', () => {
    const { result } = renderHook(() => useModelOptions())
    expect(result.current).toEqual({ models: [], loaded: false })
  })

  it('unlocks on a refused read so a later reader retries', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error('down'))
    const { result } = renderHook(() => useModelOptions())
    await waitFor(() => expect(result.current.loaded).toBe(true))
    expect(result.current.models).toEqual([])

    // a later reader retries and lands the listing
    const second = renderHook(() => useModelOptions())
    await waitFor(() => expect(second.result.current.models).toHaveLength(2))
  })

  it('dedupes concurrent reads into one request', async () => {
    let release: ((v: Response) => void) | null = null
    vi.mocked(fetch).mockImplementationOnce(
      () => new Promise<Response>((resolve) => (release = resolve)),
    )
    const a = renderHook(() => useModelOptions())
    const b = renderHook(() => useModelOptions())
    await act(async () => {
      release!(Response.json(MODELS))
    })
    await waitFor(() => expect(a.result.current.loaded).toBe(true))
    await waitFor(() => expect(b.result.current.loaded).toBe(true))
    expect(vi.mocked(fetch).mock.calls.length).toBe(1)
  })

  it('drops a reply that lands after a reset', async () => {
    let release: ((v: Response) => void) | null = null
    vi.mocked(fetch).mockImplementationOnce(
      () => new Promise<Response>((resolve) => (release = resolve)),
    )
    const { result } = renderHook(() => useModelOptions())
    resetFleetOptionsForTest()
    await act(async () => {
      release!(Response.json(MODELS))
    })

    // the late reply belongs to the dead generation, the cache stays reset
    expect(result.current).toEqual({ models: [], loaded: false })
    expect(vi.mocked(fetch).mock.calls.length).toBe(1)
  })
})
