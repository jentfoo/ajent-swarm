import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, RefObject } from 'react'

import {
  currentMatch,
  matchOffset,
  openSearch,
  searchKey,
  withItems,
  type HistorySearch,
  type SearchKey,
} from './historySearch'
import {
  clampedSelection,
  fetchRecallLines,
  type PromptRecall,
  type PromptSource,
} from './promptSource'

// emptyItems holds one stable empty source so an unset recall never makes the
// search's derived state churn between renders.
const emptyItems: readonly string[] = []

// replaceAccept is the default recall accept: a history match replaces the
// field, the way a shell reverse search lands its match on the line.
function replaceAccept(text: string): string {
  return text
}

// One committed edit lands through the draft path: the tracked caret and DOM
// selection park where the edit leaves them once the controlled commit reaches
// the textarea. `stage` parks a selection without touching the draft.
export interface PromptEdit {
  value: string
  caret: number
  end?: number
}

interface PromptHistorySearchOptions {
  // recall overrides the source-derived listing; absent, the source's
  // workspace recall is fetched on first open
  recall: PromptRecall | undefined
  source: PromptSource | undefined
  // sourceKey tags a fetched listing, so it never answers another source
  sourceKey: string
  // areaRef stashes the draft's selection at open and refocuses the field,
  // since touch opens from a button and typing starts at once
  areaRef: RefObject<HTMLTextAreaElement | null>
  // commit lands an accepted match, stage re-lands the held draft's caret on
  // a close without an accept
  commit: (next: PromptEdit) => void
  stage: (next: PromptEdit) => void
  // readValue answers what the field holds now
  readValue: () => string
  // disarm drops an armed arrow browse once an accept lands
  disarm: () => void
}

// usePromptHistorySearch runs the Ctrl+R reverse search over the recall
// source: the machine state holds the list it opened with, every render
// refilters against the current one, so a fresh source landing under an open
// search joins the matches without an effect (historySearch.withItems). While
// the search is open the textarea IS the query line, the way ajent's TUI swaps
// the editor over: claimed keydowns feed the machine directly, and everything
// a keyboard can deliver without a usable keydown (virtual keys, IME
// composition, autocorrect) lands as one value change.
export function usePromptHistorySearch({
  recall,
  source,
  sourceKey,
  areaRef,
  commit,
  stage,
  readValue,
  disarm,
}: PromptHistorySearchOptions) {
  const hasRecallProp = recall !== undefined
  const sessionId = source?.kind === 'session' ? source.sessionId : undefined
  const workspace = source?.kind === 'workspace' ? source.workspace : undefined
  const hasSource = sessionId !== undefined || workspace !== undefined

  const [rawSearch, setRawSearch] = useState<HistorySearch | null>(null)

  // Built-in recall reads the source's workspace listing, so a dialog's prompt
  // field offers the same history the session composer does. The read waits
  // for the first search to open rather than costing every mount a lookup,
  // and a refresh re-reads it for the next search.
  const [fetched, setFetched] = useState<{ key: string; items: string[] } | null>(null)
  const fetchController = useRef<AbortController | null>(null)
  useEffect(() => () => fetchController.current?.abort(), [])
  const fetchRecall = useCallback(() => {
    fetchController.current?.abort()
    const controller = new AbortController()
    fetchController.current = controller
    fetchRecallLines(sessionId, workspace, controller.signal)
      .then((items) => setFetched({ key: sourceKey, items }))
      .catch(() => {}) // aborted or failed: the search stays quiet
  }, [sessionId, workspace, sourceKey])

  const recallItems = hasRecallProp
    ? recall.items
    : fetched !== null && fetched.key === sourceKey
      ? fetched.items
      : emptyItems
  const acceptRecall = hasRecallProp ? recall.accept : replaceAccept
  const hasRecall = hasRecallProp || hasSource

  const search = useMemo(
    () =>
      rawSearch === null || rawSearch.items === recallItems
        ? rawSearch
        : withItems(rawSearch, recallItems),
    [rawSearch, recallItems],
  )
  const searchOpen = search !== null

  // searchReturn holds the draft selection the search borrows the field from:
  // stashed at open, it answers the editing chords inside the closing press
  // and re-lands the caret once the draft is back. Dormant while closed.
  const searchReturn = useRef<{ start: number; end: number } | null>(null)

  // heldSelection answers the editing chords for the draft the search
  // borrowed the field from, null while the field holds the draft itself.
  const heldSelection = useCallback(() => (search !== null ? searchReturn.current : null), [search])

  // openSearch arms the blank Ctrl+R surface. The draft's selection is
  // stashed first: the field becomes the query line until the search closes,
  // and the editing chords must find the draft's own caret.
  const openSearchOverlay = useCallback(() => {
    const el = areaRef.current
    if (search === null) {
      searchReturn.current = {
        start: el?.selectionStart ?? readValue().length,
        end: el?.selectionEnd ?? readValue().length,
      }
    }
    setRawSearch(openSearch(recallItems))
    if (hasRecallProp) recall.refresh()
    else if (hasSource) fetchRecall()
    areaRef.current?.focus({ preventScroll: true }) // touch opens from a button; typing starts now
  }, [search, areaRef, readValue, recallItems, hasRecallProp, hasSource, recall, fetchRecall])

  // closeSearch drops the search without an accept: Esc with no match, an
  // unclaimed key falling through, blur and an outside press all land here.
  // The held draft stays untouched and its own selection comes back, the
  // pending commit re-landing it once the draft is back in the field.
  const closeSearch = useCallback(() => {
    const held = search !== null ? searchReturn.current : null
    if (held !== null) {
      const value = readValue()
      const { start, end } = clampedSelection(held, value.length)
      stage({ value, caret: start, end })
    }
    setRawSearch(null)
  }, [search, readValue, stage])

  // acceptSearchMatch closes the overlay and places the match into the draft
  // through the recall's accept rule, the caret landing on the match
  // occurrence (falling back to the end when the offset cannot be located,
  // the same degradation the highlight takes). Arrow browsing restarts from
  // the list's newest entry after any accept.
  const acceptSearchMatch = useCallback(
    (text: string, query: string) => {
      setRawSearch(null)
      const next = acceptRecall(text, readValue())
      const at = matchOffset(text, query)
      commit({ value: next, caret: Math.min(at === -1 ? next.length : at, next.length) })
      disarm()
    },
    [acceptRecall, readValue, commit, disarm],
  )

  // applySearchKey feeds one machine key and resolves its outcome: accept
  // places the highlighted match, anything else updates the overlay state or
  // tears it down (the first Esc with no match closes only, draft untouched).
  const applySearchKey = useCallback(
    (key: SearchKey): void => {
      if (search === null) return
      const { search: next, outcome } = searchKey(search, key)
      if (outcome === 'close') {
        closeSearch()
        return
      }
      setRawSearch(next)
      if (outcome === 'accept') acceptSearchMatch(currentMatch(next)!, next.query)
    },
    [search, closeSearch, acceptSearchMatch],
  )

  // routeSearchKey maps one keydown onto the machine, reporting whether the
  // overlay claimed it. Unclaimed keys (a modified chord, PageUp) close the
  // overlay and fall through to the field's own handling, ajent's searchPass.
  // Shift stays a text gesture: an uppercase rune joins the query, while
  // Shift+Enter passes through. A lone modifier press is not a chord, so it
  // never closes anything, and an IME mid-composition keeps its keys while the
  // overlay waits.
  const routeSearchKey = useCallback(
    (ev: KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (search === null || ev.nativeEvent.isComposing) return search !== null
      switch (ev.key) {
        case 'Shift':
        case 'Control':
        case 'Alt':
        case 'Meta':
          return true
      }
      let key: SearchKey | undefined
      if (!ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        switch (ev.key) {
          case 'Enter':
            // Enter accepts without sending, the first Esc selects the same way
            if (!ev.shiftKey) key = { type: 'accept' }
            break
          case 'Escape':
            key = { type: 'accept' }
            break
          case 'Backspace':
            key = { type: 'backspace' }
            break
          case 'ArrowUp':
            if (!ev.shiftKey) key = { type: 'highlight', delta: -1 }
            break
          case 'ArrowDown':
            if (!ev.shiftKey) key = { type: 'highlight', delta: 1 }
            break
          default:
            if (ev.key.length === 1) key = { type: 'input', text: ev.key }
        }
      }
      if (key === undefined) {
        // unclaimed: close and let the press proceed
        closeSearch()
        return false
      }
      ev.preventDefault()
      applySearchKey(key)
      return true
    },
    [search, closeSearch, applySearchKey],
  )

  return {
    search,
    searchOpen,
    recallItems,
    hasRecall,
    heldSelection,
    openSearchOverlay,
    closeSearch,
    applySearchKey,
    routeSearchKey,
    acceptSearchMatch,
  }
}
