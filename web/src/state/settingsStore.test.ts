import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetSettingsForTest, setAutoGroup, setTitleModel, useSettings } from './settingsStore'

// The shared settings cache: a failed read leaves the defaults guesses, a
// later one-field write surfaces the server's whole document, a settled
// value never rolls back to an older snapshot, and a read that raced a
// write drops instead of landing over its confirmed value.

afterEach(() => {
  vi.unstubAllGlobals()
})

beforeEach(() => {
  resetSettingsForTest()
})

type Reply = Response | Promise<Response>

// settingsBackend routes the store's calls, GET and PUT replies under test control
function settingsBackend(get: () => Reply, put: (body: Record<string, unknown>) => Reply) {
  return vi.fn(async (url: string | URL, init?: RequestInit) => {
    const path = String(url).split('?')[0]
    if (path !== '/api/settings') throw new Error(`unexpected fetch ${String(url)}`)
    return init?.method === 'PUT' ? put(JSON.parse(String(init.body))) : get()
  })
}

describe('settingsStore', () => {
  it('reveals what a failed read hid', async () => {
    vi.stubGlobal(
      'fetch',
      settingsBackend(
        () => Response.json({}, { status: 500 }),
        () => Response.json({ titleModel: 'a/haiku', autoGroup: false }),
      ),
    )
    const { result } = renderHook(() => useSettings())
    await waitFor(() => expect(result.current.loadError).not.toBe(''))

    // the failed read leaves the stored titling model unseen
    expect(result.current.loaded).toBe(true)
    expect(result.current.titleModel).toBe('')

    await act(async () => {
      await setAutoGroup(false)
    })
    // the write reply's full document replaces the guesses
    expect(result.current.loadError).toBe('')
    expect(result.current.autoGroup).toBe(false)
    expect(result.current.titleModel).toBe('a/haiku')
  })

  it('titling write reveals the grouping', async () => {
    vi.stubGlobal(
      'fetch',
      settingsBackend(
        () => Response.json({}, { status: 500 }),
        () => Response.json({ titleModel: 'a/haiku', autoGroup: false }),
      ),
    )
    const { result } = renderHook(() => useSettings())
    await waitFor(() => expect(result.current.loadError).not.toBe(''))

    await act(async () => {
      await setTitleModel('a/haiku')
    })
    expect(result.current.loadError).toBe('')
    expect(result.current.titleModel).toBe('a/haiku')
    expect(result.current.autoGroup).toBe(false)
  })

  it('load error holds while saving', async () => {
    const putWaiters: Array<(res: Response) => void> = []
    vi.stubGlobal(
      'fetch',
      settingsBackend(
        () => Response.json({}, { status: 500 }),
        () => new Promise<Response>((resolve) => putWaiters.push(resolve)),
      ),
    )
    const { result } = renderHook(() => useSettings())
    await waitFor(() => expect(result.current.loadError).not.toBe(''))

    await act(async () => {
      void setAutoGroup(false)
    })
    // the write owns its own field only, the read failure stays visible
    expect(result.current.savingAutoGroup).toBe(true)
    expect(result.current.loadError).not.toBe('')
    expect(result.current.titleModel).toBe('')

    await act(async () => {
      putWaiters.shift()!(Response.json({ titleModel: 'a/haiku', autoGroup: false }))
    })
    expect(result.current.savingAutoGroup).toBe(false)
    expect(result.current.loadError).toBe('')
    expect(result.current.autoGroup).toBe(false)
    expect(result.current.titleModel).toBe('a/haiku')
  })

  it('failed write keeps load error', async () => {
    vi.stubGlobal(
      'fetch',
      settingsBackend(
        () => Response.json({}, { status: 500 }),
        () => Response.json({}, { status: 500 }),
      ),
    )
    const { result } = renderHook(() => useSettings())
    await waitFor(() => expect(result.current.loadError).not.toBe(''))

    await act(async () => {
      await setAutoGroup(false)
    })
    // the refusal restores the guess, nothing pretends to be stored state
    expect(result.current.autoGroupError).not.toBe('')
    expect(result.current.loadError).not.toBe('')
    expect(result.current.autoGroup).toBe(true)
    expect(result.current.titleModel).toBe('')
  })

  it('settled value survives racing replies', async () => {
    const titleWaiters: Array<(res: Response) => void> = []
    vi.stubGlobal(
      'fetch',
      settingsBackend(
        () => Response.json({ titleModel: '', autoGroup: true }),
        (body) => {
          if ('titleModel' in body) {
            return new Promise<Response>((resolve) => titleWaiters.push(resolve))
          }
          // the grouping reply snapshots before the titling write landed
          return Response.json({ titleModel: '', autoGroup: false })
        },
      ),
    )
    const { result } = renderHook(() => useSettings())
    await waitFor(() => expect(result.current.loaded).toBe(true))

    await act(async () => {
      void setTitleModel('namer-model')
    })
    await act(async () => {
      await setAutoGroup(false)
    })
    // the grouping reply's older titling value must not roll the write back
    expect(result.current.titleModel).toBe('namer-model')
    expect(result.current.autoGroup).toBe(false)

    await act(async () => {
      titleWaiters.shift()!(Response.json({ titleModel: 'namer-model', autoGroup: true }))
    })
    // and the titling reply's older grouping value must not roll the flip back
    expect(result.current.autoGroup).toBe(false)
    expect(result.current.titleModel).toBe('namer-model')
  })

  it('read lands while saving', async () => {
    const getWaiters: Array<(res: Response) => void> = []
    const putWaiters: Array<(res: Response) => void> = []
    vi.stubGlobal(
      'fetch',
      settingsBackend(
        () => new Promise<Response>((resolve) => getWaiters.push(resolve)),
        () => new Promise<Response>((resolve) => putWaiters.push(resolve)),
      ),
    )
    const first = renderHook(() => useSettings())
    await waitFor(() => expect(getWaiters).toHaveLength(1))
    await act(async () => {
      getWaiters.shift()!(Response.json({ titleModel: '', autoGroup: true }))
    })

    await act(async () => {
      void setAutoGroup(false)
    })
    // a read issued mid-write replies while the flip is still saving
    const second = renderHook(() => useSettings())
    await waitFor(() => expect(getWaiters).toHaveLength(1))
    await act(async () => {
      getWaiters.shift()!(Response.json({ titleModel: 'read-title', autoGroup: true }))
    })
    // the write owns its field, the free field takes the read
    expect(first.result.current.savingAutoGroup).toBe(true)
    expect(first.result.current.autoGroup).toBe(false)
    expect(first.result.current.titleModel).toBe('read-title')
    expect(second.result.current.savingAutoGroup).toBe(true)
    expect(second.result.current.titleModel).toBe('read-title')

    await act(async () => {
      putWaiters.shift()!(Response.json({ titleModel: 'read-title', autoGroup: false }))
    })
    expect(first.result.current.savingAutoGroup).toBe(false)
    expect(first.result.current.autoGroup).toBe(false)
    expect(first.result.current.titleModel).toBe('read-title')
  })

  it('drops a pre-write read', async () => {
    const getWaiters: Array<(res: Response) => void> = []
    const putWaiters: Array<(res: Response) => void> = []
    vi.stubGlobal(
      'fetch',
      settingsBackend(
        () => new Promise<Response>((resolve) => getWaiters.push(resolve)),
        () => new Promise<Response>((resolve) => putWaiters.push(resolve)),
      ),
    )
    const { result } = renderHook(() => useSettings())
    await waitFor(() => expect(getWaiters).toHaveLength(1))
    // the write starts while the mount's read is still out, then settles
    await act(async () => {
      void setAutoGroup(false)
    })
    await act(async () => {
      putWaiters.shift()!(Response.json({ titleModel: '', autoGroup: false }))
    })
    expect(result.current.autoGroup).toBe(false)

    // the read issued before the write replies stale, it must not apply
    await act(async () => {
      getWaiters.shift()!(Response.json({ titleModel: 'stale', autoGroup: true }))
    })
    expect(result.current.autoGroup).toBe(false)
    expect(result.current.titleModel).toBe('')
  })

  it('refused write still re-syncs', async () => {
    const getWaiters: Array<(res: Response) => void> = []
    vi.stubGlobal(
      'fetch',
      settingsBackend(
        () => new Promise<Response>((resolve) => getWaiters.push(resolve)),
        () => Response.json({}, { status: 500 }),
      ),
    )
    const first = renderHook(() => useSettings())
    await waitFor(() => expect(getWaiters).toHaveLength(1))
    await act(async () => {
      getWaiters.shift()!(Response.json({ titleModel: '', autoGroup: true }))
    })

    await act(async () => {
      void setAutoGroup(false)
    })
    // a read issued during the refused attempt still carries the server truth
    const second = renderHook(() => useSettings())
    await waitFor(() => expect(getWaiters).toHaveLength(1))
    await waitFor(() => expect(first.result.current.autoGroupError).not.toBe(''))
    await act(async () => {
      getWaiters.shift()!(Response.json({ titleModel: 'srv-title', autoGroup: true }))
    })
    expect(first.result.current.autoGroup).toBe(true)
    expect(first.result.current.titleModel).toBe('srv-title')
    expect(second.result.current.titleModel).toBe('srv-title')
  })

  it('load error clears when answered', async () => {
    const putWaiters: Array<(res: Response) => void> = []
    vi.stubGlobal(
      'fetch',
      settingsBackend(
        () => Response.json({}, { status: 500 }),
        (body) => {
          if ('autoGroup' in body) {
            return new Promise<Response>((resolve) => putWaiters.push(resolve))
          }
          return Response.json({ titleModel: 'a/haiku', autoGroup: true })
        },
      ),
    )
    const { result } = renderHook(() => useSettings())
    await waitFor(() => expect(result.current.loadError).not.toBe(''))

    await act(async () => {
      void setAutoGroup(true)
      void setTitleModel('a/haiku')
    })
    expect(result.current.loadError).not.toBe('')

    await act(async () => {
      putWaiters.shift()!(Response.json({ titleModel: '', autoGroup: true }))
    })
    // the titling reply already answered its field, the stale snapshot stands down
    expect(result.current.loadError).toBe('')
    expect(result.current.autoGroup).toBe(true)
    expect(result.current.titleModel).toBe('a/haiku')
  })

  it('drops a read that raced', async () => {
    const getWaiters: Array<(res: Response) => void> = []
    const putWaiters: Array<(res: Response) => void> = []
    vi.stubGlobal(
      'fetch',
      settingsBackend(
        () => new Promise<Response>((resolve) => getWaiters.push(resolve)),
        () => new Promise<Response>((resolve) => putWaiters.push(resolve)),
      ),
    )
    const first = renderHook(() => useSettings())
    await waitFor(() => expect(getWaiters).toHaveLength(1))
    await act(async () => {
      getWaiters.shift()!(Response.json({ titleModel: '', autoGroup: true }))
    })
    expect(first.result.current.loaded).toBe(true)
    first.unmount()

    await act(async () => {
      void setAutoGroup(false)
    })
    const second = renderHook(() => useSettings())
    await waitFor(() => expect(getWaiters).toHaveLength(1))

    await act(async () => {
      putWaiters.shift()!(Response.json({ titleModel: '', autoGroup: false }))
    })
    expect(second.result.current.autoGroup).toBe(false)
    expect(second.result.current.titleModel).toBe('')

    // the read snapshotted before the write landed, it must not apply
    await act(async () => {
      getWaiters.shift()!(Response.json({ titleModel: 'stale', autoGroup: true }))
    })
    expect(second.result.current.autoGroup).toBe(false)
    expect(second.result.current.titleModel).toBe('')
  })
})
