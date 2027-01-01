import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import type { ClipboardEvent, KeyboardEvent, PointerEvent, ReactNode, Ref, RefObject } from 'react'

import { HistorySearchOverlay } from './HistorySearchOverlay'
import { MenuPopover } from './MenuPopover'
import { touchKeyboard } from './touchKeyboard'
import { caretRow } from './visualRows'
import { clampedSelection, type PromptRecall, type PromptSource } from './promptSource'
import { CompletionMenu } from './CompletionMenu'
import { useAutosizeRows } from './useAutosizeRows'
import { useCompletionMenus } from './useCompletionMenus'
import { usePromptHistorySearch, type PromptEdit } from './usePromptHistorySearch'
import { useKillYank, useRecallBrowse } from './useRecallBrowse'

export type { PromptRecall, PromptSource }

// PromptEditorHandle exposes the editor's keyboard surfaces to a host that
// renders its own affordance for them: openSearch is the toolbar entry on
// touch keyboards, where Ctrl+R has no chord, and searchOpen answers whether
// the search holds the field right now (a drop target stands down).
export interface PromptEditorHandle {
  openSearch: () => void
  searchOpen: () => boolean
}

// PromptEditorProps are the host's side of the shared prompt field: the draft
// and its change path, where the line will execute, the optional recall
// source, and the textarea's presentation. See PromptEditor for the behavior.
interface PromptEditorProps {
  value: string
  onChange: (text: string) => void
  // source resolves @-completion and the default recall listing; absent leaves
  // both off, so a field with no target stays a plain textarea
  source?: PromptSource
  // recall overrides the source-derived recall, for hosts that merge a richer
  // listing (the session composer's transcript prompts)
  recall?: PromptRecall
  disabled?: boolean
  placeholder?: string
  // rows sizes a fixed field, autosize grows it with the draft instead
  rows?: number
  autosize?: boolean
  // leading renders before the textarea inside the field's flex row, e.g. the
  // composer's shell-mode marker
  leading?: ReactNode
  className?: string
  // popoverClassName lifts the portaled menus for their host layer, so a
  // dialog's popovers clear its backdrop
  popoverClassName?: string
  // textareaRef hands the host the field element for its own press handling
  textareaRef?: RefObject<HTMLTextAreaElement | null>
  // anchorRef widens the popovers' anchor past the textarea, e.g. to the
  // composer row that also holds its action buttons
  anchorRef?: RefObject<HTMLElement | null>
  // onEnter claims a plain Enter (no Shift, no open menu or search). Absent,
  // Enter keeps its native newline meaning.
  onEnter?: (draft: string) => void
  // onPaste sees pastes while no search is open, so the host can lift images
  // into its own attach path and leave plain text to the textarea
  onPaste?: (ev: ClipboardEvent<HTMLTextAreaElement>) => void
  'aria-label'?: string
  'aria-invalid'?: boolean
  'aria-describedby'?: string
}

// PromptEditor is the shared prompt textarea: @-path completion against the
// line's executing directory, the slash-command menu, the Ctrl+R reverse
// history search with its arrow browsing, Ctrl/Cmd+J newlines and the
// Ctrl+K/U/Y kill and yank chords, all under the same key rules whether the
// line lands in a live session now or in one that has not launched yet. The
// host owns the draft and the submit path: onEnter claims a plain Enter (its
// absence leaves Enter a newline), and every edit reaches onChange exactly
// once. autosize grows the field with the draft, capped against the visible
// viewport; rows sizes a fixed field instead.
export function PromptEditor({
  ref,
  value,
  onChange,
  source,
  recall,
  disabled = false,
  placeholder,
  rows = 3,
  autosize = false,
  leading,
  className,
  popoverClassName = 'composer-pop',
  textareaRef,
  anchorRef,
  onEnter,
  onPaste,
  'aria-label': ariaLabel,
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedBy,
}: PromptEditorProps & { ref?: Ref<PromptEditorHandle> }) {
  const innerRef = useRef<HTMLTextAreaElement>(null)
  const areaRef = textareaRef ?? innerRef
  const anchor = anchorRef ?? areaRef

  // valueRef mirrors the controlled prop so edits compare against what the
  // field holds now, not at render time. The layout effect commits with its
  // render, before a reply's task can interleave.
  const valueRef = useRef(value)
  useLayoutEffect(() => {
    valueRef.current = value
  })
  const readValue = () => valueRef.current

  // The source resolves to scalar keys so effects re-run only when the target
  // really changes, never because the caller rebuilt its source object.
  const sessionId = source?.kind === 'session' ? source.sessionId : undefined
  const workspace = source?.kind === 'workspace' ? source.workspace : undefined
  const sourceKey =
    sessionId !== undefined ? `s:${sessionId}` : workspace !== undefined ? `w:${workspace}` : ''
  const hasSource = sessionId !== undefined || workspace !== undefined

  const [caret, setCaret] = useState(0)

  // pendingSelection carries an accepted completion's caret across the
  // controlled value commit, which drops the DOM selection to end of text; a
  // search close returning the draft rides it too, with end restoring a range.
  const pendingSelectionRef = useRef<{ text: string; caret: number; end?: number } | null>(null)

  // commit lands one deliberate edit through the draft path, stage parks a
  // selection without touching the draft (the search close re-lands the held
  // draft's own caret).
  const stage = (next: PromptEdit): void => {
    pendingSelectionRef.current = { text: next.value, caret: next.caret, end: next.end }
    setCaret(next.caret)
  }
  const commit = (next: PromptEdit): void => {
    stage(next)
    onChange(next.value)
  }

  // The search accept disarms an armed arrow browse; the hook pair orders the
  // other way around, so the browse hook hands its disarm through this holder.
  const browseDisarm = useRef<() => void>(() => {})

  const searchCtl = usePromptHistorySearch({
    recall,
    source,
    sourceKey,
    areaRef,
    commit,
    stage,
    readValue,
    disarm: () => browseDisarm.current(),
  })
  const searchOpen = searchCtl.searchOpen
  const shown = searchCtl.search !== null ? searchCtl.search.query : value

  useLayoutEffect(() => {
    const pending = pendingSelectionRef.current
    if (!pending) return
    pendingSelectionRef.current = null
    const el = areaRef.current
    // A superseded commit (e.g. a send cleared the draft in the same tick)
    // no longer owns the caret.
    if (!el || el.value !== pending.text) return
    const pos = Math.min(pending.caret, el.value.length)
    const stop = Math.min(Math.max(pending.end ?? pos, pos), el.value.length)
    el.setSelectionRange(pos, stop)
  }, [value, searchOpen, areaRef])

  const menus = useCompletionMenus({
    value,
    caret,
    sourceKey,
    hasSource,
    sessionId,
    workspace,
    searchOpen,
    commit,
    onEnter,
  })

  const browse = useRecallBrowse({
    items: searchCtl.recallItems,
    value,
    readValue,
    commit,
  })
  useEffect(() => {
    browseDisarm.current = browse.disarm
  })
  const kill = useKillYank({ value, commit })

  const { capped } = useAutosizeRows(areaRef, autosize, shown)

  // draftState resolves the draft one editing chord acts on: the current value
  // with the selection the field holds. While the search borrows the field the
  // DOM selection belongs to the query, so the selection stashed at open time
  // stands in, folded onto whatever draft the host holds now.
  const draftState = (el: HTMLTextAreaElement) => {
    const value = readValue()
    const held = searchCtl.heldSelection()
    if (held === null) {
      return {
        value,
        selectionStart: el.selectionStart ?? value.length,
        selectionEnd: el.selectionEnd ?? value.length,
      }
    }
    const { start, end } = clampedSelection(held, value.length)
    return { value, selectionStart: start, selectionEnd: end }
  }

  // A fresh tap focuses before the browser's default action so WebKit's
  // keyboard reveal scroll never runs: it fights the inset lift and can land
  // the view at the page top (preventScroll is iOS 15.5+). A focused field
  // keeps native caret placement.
  const focusFreshTap = (ev: PointerEvent<HTMLTextAreaElement>) => {
    if (ev.button !== 0) return
    if (document.activeElement !== ev.currentTarget) ev.currentTarget.focus({ preventScroll: true })
  }

  // openSearchOverlay arms the blank Ctrl+R surface and dismisses every menu a
  // pending completion could resurrect when the search closes without an
  // accept: the @ lookup's key covers a reply still in flight even with no
  // menu rendered yet, menuKey keeps an open slash menu hidden.
  const openSearchOverlay = () => {
    menus.dismissAll()
    searchCtl.openSearchOverlay()
  }

  useImperativeHandle(ref, () => ({
    openSearch: openSearchOverlay,
    searchOpen: () => searchOpen,
  }))

  const onKeyDown = (ev: KeyboardEvent<HTMLTextAreaElement>) => {
    // Ctrl+R opens the reverse search with preventDefault (it reloads on some
    // browsers), while open the same press steps to older matches, the
    // overlay's only stepping key. A field with no recall source claims the
    // chord and does nothing, since a reload would cost the draft.
    if (ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === 'r') {
      if (ev.nativeEvent.isComposing) return
      ev.preventDefault()
      if (!searchCtl.hasRecall) return
      if (searchOpen) searchCtl.applySearchKey({ type: 'step-older' })
      else openSearchOverlay()
      return
    }
    if (searchOpen && searchCtl.routeSearchKey(ev)) return
    if (menus.handleMenuKey(ev)) return
    // Tab with a completable token and no live menu brings completion back:
    // ajent's Esc-dismissed menu reopens on the next Tab (complete.go), so the
    // dismissal lifts, an @ lookup skips its debounce, and focus stays in the
    // field. An empty result is an acknowledged no-op like the TUI rule flash;
    // with nothing completable at all the browser keeps its focus move.
    if (
      !searchOpen &&
      ev.key === 'Tab' &&
      !ev.shiftKey &&
      !ev.nativeEvent.isComposing &&
      menus.hasCompletion
    ) {
      ev.preventDefault()
      menus.recomplete()
      return
    }
    // Ctrl/Cmd+J mirrors Shift+Enter's newline because Chrome, Firefox and
    // Safari deliver the press to the page. Ctrl+Shift+J (DevTools) and AltGr
    // stay with the browser, a completion menu and an IME mid-composition keep
    // their keys, and an open search falls through like any unclaimed chord:
    // the press closes it and splits the draft at the selection the search
    // took over, never at the query's caret.
    if (
      menus.menuKey === '' &&
      (ev.ctrlKey || ev.metaKey) &&
      !ev.altKey &&
      !ev.shiftKey &&
      ev.key.toLowerCase() === 'j'
    ) {
      if (ev.nativeEvent.isComposing) return
      ev.preventDefault()
      const state = draftState(ev.currentTarget)
      const at = state.selectionStart
      const next = `${state.value.slice(0, at)}\n${state.value.slice(state.selectionEnd)}`
      commit({ value: next, caret: at + 1 })
      return
    }
    // Ctrl+K / Ctrl+U / Ctrl+Y carry the TUI's kill/yank into the prompt
    // (literal Ctrl only, so Meta stays with the browser and AltGr passes
    // through). The completion menus and an IME mid-composition keep their
    // keys, and an open search falls through like any unclaimed chord: the
    // press closes it and the chord edits the draft at the selection the
    // search took over. The chord is claimed even when a kill removes
    // nothing: Ctrl+K and Ctrl+U are browser chords (address bar search, view
    // source) that must not fire from the prompt.
    if (
      menus.menuKey === '' &&
      ev.ctrlKey &&
      !ev.metaKey &&
      !ev.altKey &&
      !ev.shiftKey &&
      !ev.nativeEvent.isComposing
    ) {
      const killKey = ev.key.toLowerCase()
      if (killKey === 'k' || killKey === 'u' || killKey === 'y') {
        ev.preventDefault()
        kill.applyKillKey(killKey, draftState(ev.currentTarget))
        return
      }
    }
    // Plain arrows browse the recall list, an episode always arming from its
    // newest entry, including right after a search accept. Cursor-first like
    // ajent: Up on the field's first visual row moves the caret to the
    // prompt's start and only a press already on the very first character
    // recalls older, Down mirrors this at the end. Wrapped rows are rows
    // (visualRows.ts): only a true top or bottom row jumps home, an inner
    // wrapped row stays unclaimed so the browser steps one visual row. A
    // recalled multi-line prompt is editable text, so its caret must reach an
    // edge before the next step, and any edit landing a different draft
    // disarms the browse. An IME mid-composition keeps its arrows: candidates
    // ride them, a claimed press would walk the caret to an edge.
    if (!ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey && !ev.nativeEvent.isComposing) {
      const el = ev.currentTarget
      const from = el.selectionStart
      if (from === el.selectionEnd && from !== null) {
        if (ev.key === 'ArrowUp') {
          if (from === 0) {
            if (browse.recallStep(1)) {
              ev.preventDefault()
              return
            }
          } else if (value.lastIndexOf('\n', from - 1) === -1) {
            // the caret's line is the first one: its top row jumps to the
            // prompt's start, a wrapped row beneath steps natively
            if (caretRow(el, from).row === 0) {
              ev.preventDefault()
              el.setSelectionRange(0, 0)
              return
            }
          }
        } else if (ev.key === 'ArrowDown') {
          if (from === value.length) {
            if (browse.recallStep(-1)) {
              ev.preventDefault()
              return
            }
          } else if (value.indexOf('\n', from) === -1) {
            // the caret's line is the last one: its bottom row jumps to the
            // prompt's end, a wrapped row above steps natively
            const { row, count } = caretRow(el, from)
            if (row === count - 1) {
              ev.preventDefault()
              el.setSelectionRange(value.length, value.length)
              return
            }
          }
        }
      }
    }
    if (ev.key !== 'Enter' || ev.shiftKey) return
    if (ev.nativeEvent.isComposing) return // an IME mid-composition is not a send
    if (touchKeyboard) return // Enter stays a newline; the host's button submits
    if (onEnter === undefined) return // a dialog field keeps Enter a newline
    ev.preventDefault()
    onEnter(value)
  }

  const textareaClass = [className, capped ? 'capped' : ''].filter(Boolean).join(' ') || undefined

  return (
    <>
      {menus.atOpen && (
        <CompletionMenu
          anchorRef={anchor}
          popoverClassName={popoverClassName}
          label="Path suggestions"
          kind="paths"
          entries={menus.items}
          highlight={menus.highlight}
          onClose={() => menus.dismiss(menus.itemKey)}
          onHover={menus.hover}
          onAccept={(i) => menus.acceptRow(i)}
        />
      )}
      {menus.commandOpen && (
        <CompletionMenu
          anchorRef={anchor}
          popoverClassName={popoverClassName}
          label="Commands"
          kind="commands"
          entries={menus.commands}
          highlight={menus.highlight}
          onClose={() => menus.dismiss(menus.slashKey)}
          onHover={menus.hover}
          onAccept={(i) => menus.acceptRow(i)}
        />
      )}
      {searchCtl.search !== null && (
        // rows keep the caret through prevented pointerdown, so blur only
        // fires when focus truly left the field
        <MenuPopover
          anchorRef={anchor}
          matchWidth
          restoreFocus={false}
          className={popoverClassName}
          onClose={searchCtl.closeSearch}
        >
          <HistorySearchOverlay
            search={searchCtl.search}
            onHighlight={(delta) => searchCtl.applySearchKey({ type: 'highlight', delta })}
            onAccept={(text) => searchCtl.acceptSearchMatch(text, searchCtl.search!.query)}
            onClose={() => searchCtl.applySearchKey({ type: 'close' })}
          />
        </MenuPopover>
      )}
      {leading}
      <textarea
        ref={areaRef}
        rows={autosize ? 1 : rows}
        className={textareaClass}
        value={shown}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedBy}
        disabled={disabled}
        onChange={(ev) => {
          if (searchOpen) {
            searchCtl.applySearchKey({ type: 'replace', query: ev.target.value })
            return // the draft never changes while the search holds the keys
          }
          onChange(ev.target.value)
        }}
        onPaste={(ev) => {
          // a paste joins the query, never the draft, while the search is
          // open, so its images never upload into a query
          if (searchOpen) {
            ev.preventDefault()
            searchCtl.applySearchKey({ type: 'input', text: ev.clipboardData.getData('text') })
            return
          }
          onPaste?.(ev)
        }}
        onKeyDown={onKeyDown}
        onBlur={searchCtl.closeSearch} // focus out without an accept tears the search down
        onPointerDown={focusFreshTap}
        onSelect={(ev) => {
          // the query owns the field's selection while the search holds it;
          // the draft's caret tracking stands still until it comes back
          if (!searchOpen) setCaret(ev.currentTarget.selectionStart ?? 0)
        }}
      />
    </>
  )
}
