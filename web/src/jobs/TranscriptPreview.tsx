import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'

import { describeError } from '../api/errors'
import { fleet } from '../api/endpoints'
import type { Entry } from '../api/types'
import { deriveBlocks } from '../state/derive'
import { FindBar } from '../session/FindBar'
import { EntryBlock } from '../session/EntryBlock'
import { buildSearchIndex, matchBlocks, sameMatch } from '../session/transcriptSearch'
import type { TranscriptMatch } from '../session/transcriptSearch'

// Scroll writes ride a module fn: the owner is often a caller's ref, which the
// immutability lint treats as a prop it may not see mutated inline.
function setScrollTop(el: HTMLElement, top: number) {
  el.scrollTop = top
}

// TranscriptPreview renders a recorded session's transcript for offline run
// history: the newest window first, older pages fetched on demand through the
// same cursor paging the live entries endpoint uses. The newest window opens
// on its latest entry and an older page prepends without moving the reader.
// The session-local Find surface marks the active hit's row and scrolls it
// into view, the same machinery the live transcript rides. `scrollOwner`
// names the element that scrolls this preview when a parent owns scrolling
// (the run-detail modal); absent, the preview's root scrolls.
export function TranscriptPreview({
  sessionId,
  scrollOwner,
}: {
  sessionId: string
  scrollOwner?: RefObject<HTMLElement | null>
}) {
  const [pages, setPages] = useState<Entry[][]>([])
  const [cursor, setCursor] = useState<string | undefined>(undefined)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  // One-shot: the newest window's commit pins the reader to its latest entry.
  // Older pages, errors and pending flips never set it again.
  const pinRef = useRef(false)
  // Rides the reset below so a session switch retires an in-flight older page
  // from the previous session instead of prepending into the new one.
  const sessionToken = useRef(0)
  // The previously first block's id and viewport top, restored once an older
  // page commits so loading history never moves the reader.
  const anchorRef = useRef<{ id: string; top: number } | null>(null)

  // --- transcript find ---

  // findQuery holds the open find surface's query, null while closed. The
  // index exists only while find is open: extraction walks the whole
  // recorded transcript, so idle previews never pay for it.
  const [findQuery, setFindQuery] = useState<string | null>(null)
  const [activeMatch, setActiveMatch] = useState<TranscriptMatch | null>(null)
  // dedupes the scroll a stable match would repeat, so reconciliation that
  // keeps the same hit never moves the reader
  const lastFindScrollRef = useRef('')

  const closeFind = useCallback(() => {
    setFindQuery(null)
    lastFindScrollRef.current = '' // reopening rescrolls its first target
  }, [])

  // A session switch resets the walk during render, React's documented reset
  // pattern. The effect then refetches against the fresh state.
  const [session, setSession] = useState(sessionId)
  if (session !== sessionId) {
    setSession(sessionId)
    setPages([])
    setCursor(undefined)
    setError('')
    setLoading(true)
    setLoadingOlder(false)
    setFindQuery(null)
  }

  const entries = useMemo(() => pages.flat(), [pages])
  const blocks = useMemo(
    () =>
      deriveBlocks(
        entries.map((e) => e.id),
        new Map(entries.map((e) => [e.id, e])),
      ),
    [entries],
  )

  // the recorded transcript carries no anchored diffs, so the index rides an
  // empty map
  const index = useMemo(
    () => (findQuery === null ? [] : buildSearchIndex(blocks, new Map())),
    [blocks, findQuery],
  )
  const matches = useMemo(
    () => (findQuery === null ? [] : matchBlocks(index, findQuery)),
    [index, findQuery],
  )
  const activeIdx = activeMatch === null ? -1 : matches.findIndex((m) => sameMatch(m, activeMatch))

  // the selection keeps a surviving match through reconciliation and falls to
  // the first hit when the query opens, changes past it or its block leaves:
  // the count stays truthful without the reader moving. Render-time
  // adjustment, so selection never lags input.
  if (findQuery === null || matches.length === 0) {
    if (activeMatch !== null) setActiveMatch(null)
  } else if (activeIdx === -1) {
    setActiveMatch(matches[0])
  }

  useEffect(() => {
    // Bumping retires any older-page fetch of the prior session, this walk's
    // own fetch compares against the same token. The prior walk's prepend
    // anchor retires with it, and so does find's scroll dedupe.
    const token = ++sessionToken.current
    anchorRef.current = null
    lastFindScrollRef.current = ''
    fleet
      .savedEntries(sessionId)
      .then((page) => {
        if (token !== sessionToken.current) return
        setPages([page.entries])
        setCursor(page.cursor)
        setError('')
        if (page.entries.length > 0) pinRef.current = true
      })
      .catch((err: unknown) => {
        if (token === sessionToken.current) {
          setError(describeError(err, 'Reading the transcript failed.'))
        }
      })
      .finally(() => token === sessionToken.current && setLoading(false))
  }, [sessionId])

  const loadOlder = async () => {
    // The guard pins the cursor for this walk, so a double-click cannot fire
    // two fetches for the same page. A new session retires the fetch outright.
    if (loadingOlder || cursor === undefined || cursor === '') return
    const token = sessionToken.current
    // the first block's viewport spot anchors the restore after the prepend
    const first = blocks[0]?.id
    const kept =
      first === undefined
        ? null
        : (rootRef.current?.querySelector(`[data-entry-id="${first}"]`) ?? null)
    anchorRef.current =
      first === undefined || kept === null
        ? null
        : { id: first, top: kept.getBoundingClientRect().top }
    setLoadingOlder(true)
    try {
      const { entries: older, cursor: next } = await fleet.savedEntries(sessionId, cursor)
      if (token !== sessionToken.current) return
      setPages((ps) => [older, ...ps])
      setCursor(next)
      setError('') // a prior failed page clears once a retry succeeds
    } catch (err) {
      if (token !== sessionToken.current) return
      anchorRef.current = null // no page lands, so no restore fires
      setError(describeError(err, 'Reading the transcript failed.'))
    } finally {
      if (token === sessionToken.current) setLoadingOlder(false)
    }
  }

  // The newest window lands the reader on its latest entry: the flag rides
  // the commit that rendered the entries and burns there, so nothing re-pins
  // afterwards.
  useLayoutEffect(() => {
    if (!pinRef.current) return
    pinRef.current = false
    if (blocks.length === 0) return
    const owner = scrollOwner === undefined ? rootRef.current : scrollOwner.current
    if (owner === null) return
    setScrollTop(owner, owner.scrollHeight)
  }, [blocks, scrollOwner])

  // Restores the captured spot once the older page is in the DOM: the anchored
  // block moved by exactly what prepended above it, and the scroller absorbs
  // the difference. A retired anchor (a failed page, a session swap) moves
  // nothing.
  useLayoutEffect(() => {
    const anchor = anchorRef.current
    if (anchor === null) return
    anchorRef.current = null
    const kept = rootRef.current?.querySelector(`[data-entry-id="${anchor.id}"]`) ?? null
    const owner = scrollOwner === undefined ? rootRef.current : scrollOwner.current
    if (kept === null || owner === null) return
    setScrollTop(owner, owner.scrollTop + (kept.getBoundingClientRect().top - anchor.top))
  }, [blocks, scrollOwner])

  // the active match's row scrolls into view and paints its marker, deduped
  // so a stable selection never rescrolls the reader
  useEffect(() => {
    if (activeIdx < 0) return
    const match = matches[activeIdx]
    const key = `${findQuery ?? ''}\n${match.blockId}`
    if (key === lastFindScrollRef.current) return
    lastFindScrollRef.current = key
    rootRef.current
      ?.querySelector(`[data-entry-id="${match.blockId}"]`)
      ?.scrollIntoView({ block: 'center' })
  }, [activeIdx, matches, findQuery])

  const stepFind = useCallback(
    (delta: 1 | -1) => {
      if (findQuery === null || matches.length === 0) return
      setActiveMatch((prev) => {
        const at = prev === null ? -1 : matches.findIndex((m) => sameMatch(m, prev))
        return matches[at < 0 ? 0 : (at + delta + matches.length) % matches.length]
      })
    },
    [findQuery, matches],
  )

  return (
    <div className="transcript-preview-wrap">
      <div className="preview-find">
        {findQuery === null ? (
          <button
            type="button"
            className="find-open"
            aria-label="Find in transcript"
            onClick={() => setFindQuery('')}
          >
            Find
          </button>
        ) : (
          <FindBar
            query={findQuery}
            count={matches.length}
            active={activeIdx}
            activeMatch={activeIdx >= 0 ? matches[activeIdx] : null}
            onQuery={setFindQuery}
            onStep={stepFind}
            onClose={closeFind}
          />
        )}
      </div>
      <div ref={rootRef} className="transcript-preview" aria-label="Recorded transcript">
        {/* the pager leads the entries, matching the live transcript's control */}
        {cursor ? (
          <button
            type="button"
            className="load-older"
            onClick={() => void loadOlder()}
            disabled={loadingOlder}
          >
            {loadingOlder ? 'Loading earlier history…' : 'Load earlier history'}
          </button>
        ) : null}
        {error !== '' && <p className="error-text">{error}</p>}
        {loading && (
          <p className="muted" role="status" aria-busy="true">
            Loading the transcript…
          </p>
        )}
        {!loading && entries.length === 0 && error === '' && (
          <p className="muted">This session recorded nothing.</p>
        )}
        {blocks.map((b) => (
          <div
            key={b.id}
            className={
              activeIdx >= 0 && matches[activeIdx].blockId === b.id ? 'find-target' : undefined
            }
          >
            <EntryBlock block={b} />
          </div>
        ))}
      </div>
    </div>
  )
}
