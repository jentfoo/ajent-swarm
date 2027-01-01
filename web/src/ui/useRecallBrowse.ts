import { useLayoutEffect, useRef } from 'react'

import { killLineEnd, killLineStart, yank } from './editKeys'
import type { EditState, KillSnapshot } from './editKeys'
import type { PromptEdit } from './usePromptHistorySearch'

interface RecallBrowseOptions {
  // items are the resolved recall listing, newest first
  items: readonly string[]
  value: string
  // readValue answers what the field holds now
  readValue: () => string
  // commit lands one recall fill through the draft path
  commit: (next: PromptEdit) => void
}

// useRecallBrowse arms and walks the arrow-key prompt history: the list
// snapshot, the position inside it, the draft to restore at the end, and the
// text the last recall step wrote. Every non-recall replacement disarms it via
// the value check below (ajent's fragile-by-design browsing rule: an edge
// arrow must never restore held state over fresh content).
export function useRecallBrowse({ items, value, readValue, commit }: RecallBrowseOptions) {
  const promptNav = useRef<{
    items: readonly string[]
    index: number
    stash: string
    expected: string
  } | null>(null)
  useLayoutEffect(() => {
    if (promptNav.current !== null && value !== promptNav.current.expected) promptNav.current = null
  })

  // replaceDraft applies one recall fill: the caret parks at the end like
  // every programmatic fill.
  const replaceDraft = (text: string) => {
    commit({ value: text, caret: text.length })
  }

  // recallStep walks the armed list: delta 1 recalls older, -1 newer, and
  // past the newest the held draft comes back. Only an up arrow at the
  // draft's edge arms a fresh episode, always from the list's newest entry.
  const recallStep = (delta: 1 | -1): boolean => {
    let nav = promptNav.current
    if (nav === null) {
      if (delta !== 1 || items.length === 0) return false
      nav = { items, index: -1, stash: readValue(), expected: readValue() }
    }
    const at = nav.index + delta
    if (at >= nav.items.length) {
      promptNav.current = nav // already holding the oldest prompt
      return true
    }
    if (at < 0) {
      promptNav.current = null // the live buffer is back, the episode ends
      replaceDraft(nav.stash)
      return true
    }
    const text = nav.items[at]
    promptNav.current = { ...nav, index: at, expected: text }
    replaceDraft(text)
    return true
  }

  // disarm drops an armed browse once a search accept lands a draft.
  const disarm = () => {
    promptNav.current = null
  }

  return { recallStep, disarm }
}

interface KillYankOptions {
  value: string
  // commit lands one kill or restore through the draft path
  commit: (next: PromptEdit) => void
}

// useKillYank holds the last kill's restore point and the value that kill
// wrote: Ctrl+Y restores and consumes it, any other edit drops it, editor.go's
// one-level undo rule. The kill math stays pure (editKeys.ts).
export function useKillYank({ value, commit }: KillYankOptions) {
  const killYank = useRef<KillSnapshot | null>(null)
  useLayoutEffect(() => {
    if (killYank.current !== null && value !== killYank.current.expected) killYank.current = null
  })

  // applyKillKey runs one TUI kill/yank chord over the resolved draft state.
  // An empty kill touches nothing so an older snapshot stays held, a restore
  // consumes its snapshot, and the layout effect above drops it on any other
  // edit.
  const applyKillKey = (key: 'k' | 'u' | 'y', state: EditState): void => {
    if (key !== 'y') {
      const killed = key === 'k' ? killLineEnd(state) : killLineStart(state)
      if (killed === undefined) return
      killYank.current = killed.snapshot
      commit({ value: killed.next.value, caret: killed.next.selectionStart })
      return
    }
    const restored = yank(killYank.current)
    if (restored === undefined) return
    killYank.current = null // the restore consumes the snapshot
    commit({ value: restored.value, caret: restored.selectionStart })
  }

  return { applyKillKey }
}
