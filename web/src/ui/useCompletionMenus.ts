import { useCallback, useEffect, useMemo, useState } from 'react'
import type { KeyboardEvent } from 'react'

import type { FileSuggestion } from '../api/types'
import { atTokenBefore } from './atCompletion'
import { matchCommands, slashQuery, type CommandDoc } from './commands'
import { touchKeyboard } from './touchKeyboard'
import { atMenuKey, fetchFiles } from './promptSource'
import type { PromptEdit } from './usePromptHistorySearch'

interface CompletionMenusOptions {
  value: string
  caret: number
  // sourceKey tags lookups and dismissal identities, so replies and hides
  // never cross sources
  sourceKey: string
  hasSource: boolean
  sessionId: string | undefined
  workspace: string | undefined
  // searchOpen gates both menus: the search claims the field's keys until it
  // closes, so a late files reply cannot reopen a menu underneath it
  searchOpen: boolean
  // commit lands an accepted completion through the draft path
  commit: (next: PromptEdit) => void
  // onEnter serves a moved Enter that completes first and sends in one press
  onEnter: ((draft: string) => void) | undefined
}

// useCompletionMenus runs the @-path and slash-command completions: the
// caret's token drives a debounced files lookup, Tab or an arrow-moved Enter
// accepts and drops the caret after the token, a plain Enter sends as typed,
// and a Tab with no live menu re-completes (ajent's Esc-dismissed menu comes
// back). The token is derived, so a closed menu never holds stale state or
// intercepts keys.
export function useCompletionMenus({
  value,
  caret,
  sourceKey,
  hasSource,
  sessionId,
  workspace,
  searchOpen,
  commit,
  onEnter,
}: CompletionMenusOptions) {
  // suggestions tag their rows with the source and query they answered, so
  // rows fetched for an earlier token or directory never render while the
  // fresh lookup is debounced or in flight, and fresh rows appear the moment
  // they land.
  const [suggestions, setSuggestions] = useState<{
    key: string
    items: FileSuggestion[]
  } | null>(null)
  // pick scopes the highlight and navigation to one menu query: a new query
  // derives fresh defaults, so no effect ever resets stale selection state.
  // Keys carry the menu's identity, so the @-menu and the command menu share
  // the one machine without colliding.
  const [pick, setPick] = useState({ key: '', index: 0, moved: false })
  // dismissed names one hidden menu identity, good until its query changes
  const [dismissed, setDismissed] = useState<string | null>(null)
  // forcedQuery names the @ lookup Tab demanded now: a Tab with no live menu
  // re-completes at once (ajent's Esc-dismissed menu comes back), skipping the
  // typing debounce instead of waiting it out.
  const [forcedQuery, setForcedQuery] = useState<string | null>(null)
  const token = atTokenBefore(value, caret)
  const query = token?.query
  // itemKey is the @ menu's one identity: files replies are tagged with it and
  // dismissal stores it, so Escape or an opened search hides a reply still in
  // flight for that query, not only rows already rendered
  const itemKey = token !== null ? atMenuKey(sourceKey, token.query) : ''
  const items = useMemo(
    () => (suggestions !== null && suggestions.key === itemKey ? suggestions.items : []),
    [suggestions, itemKey],
  )
  // slash-command completion rides the same key rules over a table held as
  // data (commands.ts): the menu opens the moment a line-initial `/` starts
  // the draft, narrows per keystroke, and never blocks a hand-typed line.
  const slash = slashQuery(value, caret)
  const commands = useMemo(() => (slash !== null ? matchCommands(slash) : []), [slash])
  const slashKey = slash !== null ? `cmd:${slash}` : ''
  const atOpen = searchOpen === false && token !== null && items.length > 0 && itemKey !== dismissed
  const commandOpen =
    searchOpen === false && slash !== null && commands.length > 0 && slashKey !== dismissed

  // One lookup per token query, debounced while typing. Tab forces its token's
  // lookup through with no delay; later queries debounce again.
  useEffect(() => {
    if (query === undefined || !hasSource) return
    const controller = new AbortController()
    const timer = setTimeout(
      () => {
        fetchFiles(sessionId, workspace, query, controller.signal)
          .then((rows) => setSuggestions({ key: atMenuKey(sourceKey, query), items: rows }))
          .catch(() => {}) // a failed lookup just leaves the menu quiet
      },
      query === forcedQuery ? 0 : 120,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [sessionId, workspace, sourceKey, query, forcedQuery, hasSource])

  // One completion menu can be open at most: a line-initial `/` leaves no
  // whitespace an @ token needs before it, and an @ at line start leaves no
  // leading `/`. The key rules below run off these three values, so the two
  // menus can never drift apart.
  const menuKey = atOpen ? itemKey : commandOpen ? slashKey : ''
  const menuCount = atOpen ? items.length : commandOpen ? commands.length : 0
  const highlight = menuKey !== '' && pick.key === menuKey ? pick.index : 0
  const moved = menuKey !== '' && pick.key === menuKey && pick.moved

  // accept replaces the token with the highlighted suggestion: directories
  // keep their separator so completion continues, files end the token. The
  // tracked caret and DOM selection land after the insertion (past a file's
  // trailing space) once the controlled commit reaches the textarea.
  const accept = useCallback(
    (suggestion: FileSuggestion): string => {
      if (token === null) return value
      const insert = `${suggestion.path}${suggestion.dir ? '' : ' '}`
      const nextCaret = token.start + 1 + insert.length
      const next = `${value.slice(0, token.start)}@${insert}${value.slice(caret)}`
      commit({ value: next, caret: nextCaret })
      // a following Enter submits instead of completing again
      setPick({ key: '', index: 0, moved: false })
      return next
    },
    [token, value, caret, commit],
  )

  // acceptCommand splices the chosen command over the slash query, the
  // trailing space ends the token since most commands take an argument, and
  // the next Enter submits. Returns the draft it produced so a moved Enter
  // can send it in one press.
  const acceptCommand = useCallback(
    (cmd: CommandDoc): string => {
      if (slash === null) return value
      const insert = `/${cmd.name} `
      const next = `${insert}${value.slice(caret)}`
      commit({ value: next, caret: insert.length })
      // a following Enter submits instead of completing again
      setPick({ key: '', index: 0, moved: false })
      return next
    },
    [slash, value, caret, commit],
  )
  const acceptRow = useCallback(
    (i: number): string =>
      atOpen ? accept(items[i] ?? items[0]) : acceptCommand(commands[i] ?? commands[0]),
    [atOpen, accept, items, acceptCommand, commands],
  )
  const hover = useCallback(
    (index: number) => setPick({ key: menuKey, index, moved: true }),
    [menuKey],
  )

  // recomplete brings completion back after a dismissal: the dismissal lifts,
  // an @ lookup skips its debounce. Ajent's Esc-dismissed menu reopens on the
  // next Tab (complete.go); an empty result is an acknowledged no-op like the
  // TUI rule flash.
  const recomplete = useCallback(() => {
    setDismissed(null)
    setPick({ key: '', index: 0, moved: false })
    if (query !== undefined && hasSource) setForcedQuery(query)
  }, [query, hasSource])

  // dismissAll hides every menu a pending completion could resurrect when the
  // search closes without an accept: the @ lookup's key covers a reply still
  // in flight even with no menu rendered yet, menuKey keeps an open slash
  // menu hidden.
  const dismissAll = useCallback(() => {
    setSuggestions(null)
    setPick({ key: '', index: 0, moved: false })
    setDismissed(itemKey || menuKey)
  }, [itemKey, menuKey])

  // handleMenuKey serves the keydown rules of a live menu, reporting whether
  // the press was claimed. A claimed press never reaches the field's own
  // handling; an unclaimed one (an un-moved Enter) falls through.
  const handleMenuKey = (ev: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (menuKey === '') return false
    // an IME mid-composition keeps its keys: candidates and cancel ride them
    if (ev.nativeEvent.isComposing) return true
    switch (ev.key) {
      case 'Tab':
        ev.preventDefault()
        acceptRow(highlight)
        return true
      case 'ArrowDown':
        ev.preventDefault()
        setPick((p) => ({
          key: menuKey,
          index: Math.min(p.key === menuKey ? p.index + 1 : 1, menuCount - 1),
          moved: true,
        }))
        return true
      case 'ArrowUp':
        ev.preventDefault()
        setPick((p) => ({
          key: menuKey,
          index: Math.max(p.key === menuKey ? p.index - 1 : 0, 0),
          moved: true,
        }))
        return true
      case 'Enter':
        // Shift+Enter keeps its newline meaning while a menu is open. On
        // touch, Enter accepts the highlighted row so completion keeps
        // working without modifiers, on desktop a moved selection completes
        // first, then sends, and an un-moved one falls through to the plain
        // Enter rule below (the TUI overlay's key rules).
        if (!ev.shiftKey) {
          if (touchKeyboard) {
            ev.preventDefault()
            acceptRow(highlight)
            return true
          }
          if (moved) {
            ev.preventDefault()
            const next = acceptRow(highlight)
            onEnter?.(next)
            return true
          }
        }
        return false
      case 'Escape':
        ev.preventDefault()
        setDismissed(menuKey) // the same query stays hidden until it changes
        return true
      default:
        return false
    }
  }

  return {
    atOpen,
    commandOpen,
    menuKey,
    menuCount,
    highlight,
    moved,
    items,
    commands,
    itemKey,
    slashKey,
    token,
    slash,
    hasCompletion: token !== null || slash !== null,
    accept,
    acceptCommand,
    acceptRow,
    hover,
    dismiss: setDismissed,
    recomplete,
    dismissAll,
    handleMenuKey,
  }
}
