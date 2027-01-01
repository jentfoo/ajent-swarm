import { useEffect, useRef } from 'react'
import type { SetURLSearchParams } from 'react-router'

import type { SessionStatus } from '../api/types'
import { reachableSession } from '../state/chainable'
import { tileFor, paneIds } from '../state/tileTree'
import type { TileNode } from '../state/tileTree'
import type { TileLayout } from '../state/layoutProfile'

interface TileSeedingOptions {
  sessions: readonly SessionStatus[]
  sessionsLoaded: boolean
  tree: TileNode | null
  searchParams: { get: (name: string) => string | null }
  setSearchParams: SetURLSearchParams
  setTileLayout: (tile: TileLayout) => void
}

// useTileSeeding owns the tile workspace's auto-tiling: an explicit ?open=
// list (the Tile button's live set or a sessions-grid selection) retiles from
// scratch on every fresh navigation carrying it, a request nothing resolves
// once the roster has loaded is stale and drops instead of wedging the screen
// behind its param, and an empty layout seeds every reachable session once
// per mount -- a mount that started with panes never re-seeds once they
// close, so emptying the workspace stays possible.
export function useTileSeeding({
  sessions,
  sessionsLoaded,
  tree,
  searchParams,
  setSearchParams,
  setTileLayout,
}: TileSeedingOptions): void {
  // Auto-tiling seeds once per mount: an empty layout tiles every reachable
  // session, while later closes keep their emptiness instead of re-seeding.
  const seededRef = useRef(false)
  // a mount that started with panes never auto-tiles after they all close
  const seenTreeRef = useRef(tree !== null)
  // the last explicit ?open= list applied, so one request tiles exactly once
  const openedRef = useRef<string | null>(null)

  useEffect(() => {
    const open = searchParams.get('open')
    if (open !== null) {
      if (openedRef.current === open) return // this exact request already tiled
      const known = new Set(sessions.map((s) => s.sessionId))
      // searchParams.get already percent-decoded the list once
      const ids = open
        .split(',')
        .map((id) => id.trim())
        .filter((id) => known.has(id))
      if (ids.length > 0) {
        openedRef.current = open
        setSearchParams({}, { replace: true }) // deep links clean up after tiling
        const next = tileFor(ids)
        setTileLayout({ tree: next, focusedPaneId: paneIds(next)[0] })
        return
      }
      if (!sessionsLoaded) return // wait for the sessions list to catch up
      setSearchParams({}, { replace: true }) // all stale: give up on the request
      // openedRef stays unset, so a re-navigation of this same stale list
      // retries the lookup instead of reading as an already-served request
      return
    }
    // no ?open= means no request is pending: re-arm the once guard so a
    // repeat navigation retiles even with an unchanged live set
    openedRef.current = null
    if (tree !== null) {
      seenTreeRef.current = true
      return
    }
    if (seenTreeRef.current || seededRef.current) return
    const ids = sessions.filter(reachableSession).map((s) => s.sessionId)
    if (ids.length === 0) return
    seededRef.current = true
    const next = tileFor(ids)
    // focus lands on the first pane: focusedPaneId is a pane id in the
    // persisted layout profile, not a session id
    setTileLayout({ tree: next, focusedPaneId: paneIds(next)[0] })
    // seeding runs once per mount, guards above keep later dep changes quiet
  }, [tree, sessions, sessionsLoaded, setTileLayout, setSearchParams, searchParams])
}
