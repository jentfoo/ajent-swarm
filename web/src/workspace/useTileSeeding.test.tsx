import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { useTileSeeding } from './useTileSeeding'
import { ChildState } from '../api/types'
import type { SessionStatus } from '../api/types'
import { paneIds, tileFor } from '../state/tileTree'
import type { TileNode } from '../state/tileTree'

const A = '01ASESSION000000000001'
const B = '01BSESSION000000000001'

function setup({
  sessions = [A, B],
  sessionsLoaded = true,
  search = new URLSearchParams(),
}: {
  sessions?: string[]
  sessionsLoaded?: boolean
  search?: URLSearchParams
} = {}) {
  const setTileLayout = vi.fn()
  const setSearchParams = vi.fn()
  let tree: TileNode | null = null
  const utils = renderHook(
    ({ tree, search }: { tree: TileNode | null; search: URLSearchParams }) =>
      useTileSeeding({
        sessions: sessions.map((id): SessionStatus => ({
          sessionId: id,
          state: ChildState.Online,
          seatHeld: false,
          seatOurs: false,
          running: false,
          idle: true,
          queued: 0,
          openInteractions: 0,
          spawnedBy: 'external',
        })),
        sessionsLoaded,
        tree,
        searchParams: search,
        setSearchParams,
        setTileLayout,
      }),
    { initialProps: { tree: tree as TileNode | null, search } },
  )
  const commit = (next: TileNode | null) => {
    tree = next
    utils.rerender({ tree, search })
  }
  return { setTileLayout, setSearchParams, commit, ...utils }
}

describe('useTileSeeding', () => {
  it('seeds an empty layout once per mount', async () => {
    const { setTileLayout } = setup()
    await waitFor(() => expect(setTileLayout).toHaveBeenCalledTimes(1))
    // tileFor mints fresh pane ids per run, so compare the shape and focus
    const laid = setTileLayout.mock.calls[0][0]
    expect(JSON.stringify(laid.tree)).toContain(A)
    expect(JSON.stringify(laid.tree)).toContain(B)
    expect(laid.focusedPaneId).toEqual(paneIds(laid.tree)[0])
  })

  it('keeps the emptiness after a mount that closed its panes', async () => {
    const { setTileLayout, commit } = setup()
    await waitFor(() => expect(setTileLayout).toHaveBeenCalledTimes(1))
    act(() => commit(tileFor([A])))
    // the tree went away again: a seen mount never re-seeds
    act(() => commit(null))
    expect(setTileLayout).toHaveBeenCalledTimes(1)
  })

  it('retiles from an explicit open list once', async () => {
    const { setTileLayout, setSearchParams } = setup({
      search: new URLSearchParams(`open=${A},${B}`),
    })
    await waitFor(() => expect(setTileLayout).toHaveBeenCalledTimes(1))
    expect(setSearchParams).toHaveBeenCalledWith({}, { replace: true })
    const laid = setTileLayout.mock.calls[0][0]
    expect(JSON.stringify(laid.tree)).toContain(A)
    expect(JSON.stringify(laid.tree)).toContain(B)
  })

  it('drops a stale open list once the roster has loaded', async () => {
    const { setTileLayout, setSearchParams } = setup({
      search: new URLSearchParams('open=01MISSING000000000001'),
    })
    await waitFor(() => expect(setSearchParams).toHaveBeenCalledWith({}, { replace: true }))
    expect(setTileLayout).not.toHaveBeenCalled()
  })

  it('a malformed open id reads as stale', async () => {
    // a stray % would throw a second decode; the param decodes once and the
    // id simply never matches the roster
    const { setTileLayout, setSearchParams } = setup({
      search: new URLSearchParams('open=%'),
    })
    await waitFor(() => expect(setSearchParams).toHaveBeenCalledWith({}, { replace: true }))
    expect(setTileLayout).not.toHaveBeenCalled()
  })

  it('waits for the roster before calling an open list stale', () => {
    const { setTileLayout, setSearchParams } = setup({
      sessionsLoaded: false,
      search: new URLSearchParams('open=01MISSING000000000001'),
    })
    expect(setSearchParams).not.toHaveBeenCalled()
    expect(setTileLayout).not.toHaveBeenCalled()
  })
})
