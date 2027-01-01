import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { DerivedBlock } from '../state/derive'
import type { DiffView } from '../state/eventApplier'
import { buildSearchIndex, matchBlocks, nearestFrom, sameMatch } from './transcriptSearch'
import type { TranscriptMatch } from './transcriptSearch'

// findTargetClass marks the row holding the active match, the one hook both
// reading surfaces share so the selector stays a single spelling.
export const findTargetClass = 'find-target'

// useTranscriptFind owns the session-local find machinery both reading
// surfaces share: the query, the index built only while find is open, the
// match list, and the active selection that reconciles without moving the
// reader. `scrollTo` receives every freshly targeted match with its block's
// index; the hook dedupes repeats so stepping inside one row retargets
// nothing and a kept match never scrolls.
export interface TranscriptFind {
  query: string | null
  setQuery: (query: string) => void
  matches: TranscriptMatch[]
  activeIdx: number
  step: (delta: 1 | -1) => void
  close: () => void
}

export function useTranscriptFind(
  blocks: DerivedBlock[],
  anchoredDiffs: ReadonlyMap<string, DiffView[]>,
  scrollTo: (match: TranscriptMatch, blockIdx: number) => void,
  getFirstVisibleIdx: () => number,
): TranscriptFind {
  // findQuery holds the open find surface's query, null while closed. Opening
  // never moves the reading position and closing preserves it.
  const [findQuery, setFindQuery] = useState<string | null>(null)
  const [activeMatch, setActiveMatch] = useState<TranscriptMatch | null>(null)
  // The find index exists only while find is open: extraction walks the whole
  // transcript, so settled streaming turns never pay for it.
  const index = useMemo(
    () => (findQuery === null ? [] : buildSearchIndex(blocks, anchoredDiffs)),
    [blocks, anchoredDiffs, findQuery],
  )
  const matches = useMemo(
    () => (findQuery === null ? [] : matchBlocks(index, findQuery)),
    [index, findQuery],
  )
  const activeIdx = activeMatch === null ? -1 : matches.findIndex((m) => sameMatch(m, activeMatch))
  // The active match's block row, refreshed while it survives, so a vanished
  // block still anchors selection where it stood. State beside the active
  // match: the render-time adjustment the compiler lint accepts.
  const [activePos, setActivePos] = useState(-1)

  // Keeps the selection honest without moving the reader: a query change
  // (open, type, close) resets deterministically to the match nearest the
  // reading position, and reconciliation keeps the active match or its
  // nearest survivor so live updates only ever refresh the count. Render-time
  // state adjustment, so selection never lags input.
  const [seenQuery, setSeenQuery] = useState<string | null>(null)
  if (findQuery !== seenQuery) {
    setSeenQuery(findQuery)
    if (findQuery === null || matches.length === 0) {
      if (activeMatch !== null) setActiveMatch(null)
    } else {
      // first hit at or after the reading row, else the latest
      const anchor = getFirstVisibleIdx()
      setActiveMatch(matches[nearestFrom(matches, { blockIdx: anchor, region: 0, at: 0 })])
    }
  } else if (findQuery !== null && matches.length > 0 && activeIdx === -1) {
    // the active match vanished through reconciliation, or matches refilled
    // under a held query: the nearest survivor keeps the count truthful
    if (activeMatch === null) {
      setActiveMatch(matches[0])
    } else {
      const liveIdx = blocks.findIndex((b) => b.id === activeMatch.blockId)
      // a vanished block has no row, its last known one anchors instead
      const pos = {
        blockIdx: liveIdx === -1 ? activePos : liveIdx,
        region: activeMatch.region,
        at: activeMatch.at,
      }
      setActiveMatch(matches[nearestFrom(matches, pos)])
    }
  }
  // track the active match's row while it survives; the guard keeps the
  // render-phase update from re-firing on an unchanged value
  if (activeIdx >= 0 && matches[activeIdx]!.blockIdx !== activePos) {
    setActivePos(matches[activeIdx]!.blockIdx)
  }

  // lastFindScroll dedupes the scroll a stable match would repeat: stepping
  // between hits in one row retargets nothing, and reconciliation that keeps
  // the same hit never moves the reader.
  const lastFindScrollRef = useRef('')
  useEffect(() => {
    if (activeIdx < 0) return
    const match = matches[activeIdx]
    const key = `${findQuery}\n${match.blockId}`
    if (key === lastFindScrollRef.current) return
    lastFindScrollRef.current = key
    const idx = blocks.findIndex((b) => b.id === match.blockId)
    if (idx < 0) return
    scrollTo(match, idx)
  }, [activeIdx, matches, blocks, scrollTo, findQuery])

  const step = useCallback(
    (delta: 1 | -1) => {
      if (findQuery === null || matches.length === 0) return
      setActiveMatch((prev) => {
        const at = prev === null ? -1 : matches.findIndex((m) => sameMatch(m, prev))
        return matches[at < 0 ? 0 : (at + delta + matches.length) % matches.length]
      })
    },
    [findQuery, matches],
  )

  const close = useCallback(() => {
    setFindQuery(null)
    lastFindScrollRef.current = '' // reopening rescrolls its first target
  }, [])

  return {
    query: findQuery,
    setQuery: setFindQuery,
    matches,
    activeIdx,
    step,
    close,
  }
}
