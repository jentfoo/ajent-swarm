import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useAttachments } from './useAttachments'

// The hook's queue mechanics the Composer cannot observe: a paste landing
// mid-batch joins the pump, the attaching gate reads synchronously, and a
// disabled or empty call attaches nothing. The inline/upload/failure matrix
// itself is Composer.test.tsx's to own.

function binFile(name = 'shot.png'): File {
  return new File([new Blob(['\u0089PNG'])], name, { type: 'image/png' })
}

describe('useAttachments', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ path: '/store/upload.png' }))),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('joins a mid-batch call with its chips showing', async () => {
    const onLanded = vi.fn()
    const { result } = renderHook(() => useAttachments('01A', { disabled: false, onLanded }))
    // one release per upload, the pump runs the joined group after the first
    const releases: (() => void)[] = []
    vi.mocked(fetch).mockImplementation(
      () =>
        new Promise<Response>((resolve) =>
          releases.push(() => resolve(Response.json({ path: '/store/x.png' }))),
        ),
    )
    const first = result.current.attach([binFile('first.png')])
    // a paste lands before the first group settles
    await result.current.attach([binFile('second.png')])
    await waitFor(() =>
      expect(result.current.uploads.map((u) => u.name)).toEqual(['first.png', 'second.png']),
    )
    // the pump drains group by group, each upload needs its release as it starts
    await waitFor(() => expect(releases).toHaveLength(1))
    act(() => releases.splice(0).forEach((release) => release()))
    await waitFor(() => expect(releases).toHaveLength(1))
    act(() => releases.splice(0).forEach((release) => release()))
    await first
    await waitFor(() => expect(result.current.attaching).toBe(false))
    expect(onLanded).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetch).mock.calls).toHaveLength(2) // both groups rode the wire
  })

  it('gates attach while disabled and drops an empty call', () => {
    const onLanded = vi.fn()
    const { result } = renderHook(() => useAttachments('01A', { disabled: true, onLanded }))
    act(() => {
      void result.current.attach([binFile()])
      void result.current.attach(null)
    })
    expect(result.current.uploads).toEqual([])
  })

  it('flags attaching synchronously through the gate', async () => {
    const onLanded = vi.fn()
    const { result } = renderHook(() => useAttachments('01A', { disabled: false, onLanded }))
    expect(result.current.isAttaching()).toBe(false)
    let release: (() => void) | null = null
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(Response.json({ path: '/store/upload.png' }))
        }),
    )
    await act(async () => {
      const run = result.current.attach([binFile()])
      expect(result.current.isAttaching()).toBe(true)
      release!()
      await run
    })
    expect(result.current.isAttaching()).toBe(false)
  })
})
