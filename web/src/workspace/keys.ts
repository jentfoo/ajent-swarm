// Keyboard plumbing shared by both workspace modes. Plain keys drive the
// focus queue and pane digits, mod (Ctrl/Cmd) drives tile management, Alt
// arrows resize. Editable targets always win: typing in the composer or a
// dialog answer must never move the workspace, and every binding rests
// behind an open overlay layer, leaving keys to what shows there. Plain
// keys also stand down on a focused button or link so Enter activates that
// control instead of being swallowed by a shortcut. An event another
// listener already claimed (defaultPrevented) is left alone entirely, and
// the digits rest while a focused pane's head dialog answers them itself.
import { useEffect } from 'react'

import { caretInInput } from '../lib/keys'
import { useLatest } from '../hooks/primitives/useLatest'
import { dialogDigitsClaimed } from '../session/dialogKeys'
import { pressIsUnclaimed } from '../ui/keys'

export type Direction = 'left' | 'right' | 'up' | 'down'

// Arrow keys report the same key name regardless of shift, one table serves
// both the mod focus moves and the alt resizes.
const arrowDirections: Record<string, Direction> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
}

export interface WorkspaceKeyHandlers {
  onNext?: () => void // j
  onPrevious?: () => void // k
  onOpen?: () => void // Enter
  onReview?: () => void // r
  onDigit?: (position: number) => void // 1..9
  onEscape?: () => void
  onShortcuts?: () => void // ?
  onSplitRight?: () => void // mod+\
  onSplitDown?: () => void // mod+shift+\
  onFocusDirection?: (dir: Direction) => void // mod+arrow
  onResize?: (dir: Direction) => void // alt+arrow
}

// useWorkspaceKeys binds the workspace's global keys, pass null handlers to
// unbind. Handled events preventDefault so the browser never scrolls or
// closes the tab out from under the shortcut.
export function useWorkspaceKeys(handlers: WorkspaceKeyHandlers): void {
  const ref = useLatest(handlers) // the key effect below always reads the latest

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const h = ref.current
      const mod = ev.ctrlKey || ev.metaKey
      // an earlier listener that claimed the event wins, e.g. the viewed
      // session's Escape interrupt, an IME mid-composition keeps its keys,
      // and behind an open overlay layer every binding rests, leaving keys
      // to what the layer shows instead of rows and panes its backdrop
      // hides. The chord families this body binds ride past the plain-press
      // chord gate, it refuses their claims and compositions itself.
      if (!pressIsUnclaimed(ev, { overlays: true, allowChords: true })) return
      // editable targets win
      if (caretInInput(ev.target)) return

      if (ev.key === 'Escape' && !mod && !ev.altKey) {
        h.onEscape?.()
        return
      }
      if (ev.key === '?' && !mod && !ev.altKey) {
        ev.preventDefault()
        h.onShortcuts?.()
        return
      }
      if (mod && !ev.altKey) {
        // Shift turns '\' into '|', so splits match the physical key through
        // ev.code instead of the produced character.
        if (ev.code === 'Backslash') {
          ev.preventDefault()
          if (ev.shiftKey) h.onSplitDown?.()
          else h.onSplitRight?.()
          return
        }
        const dir = arrowDirections[ev.key]
        if (dir !== undefined) {
          ev.preventDefault()
          h.onFocusDirection?.(dir)
        }
        return
      }
      if (ev.altKey && !mod) {
        const dir = arrowDirections[ev.key]
        if (dir !== undefined) {
          ev.preventDefault()
          h.onResize?.(dir)
        }
        return
      }
      if (mod || ev.altKey) return
      // a focused real button or link keeps its native activation, so Enter
      // clicks the control instead of being swallowed by a queue shortcut
      // role-button markup gets no native activation, keys keep answering it
      const target = ev.target
      if (target instanceof HTMLButtonElement || target instanceof HTMLAnchorElement) return

      // Plain keys preventDefault only when a handler is bound, so unclaimed
      // keys keep browser semantics like Enter activating a focused control.
      const fire = (fn?: () => void) => {
        if (!fn) return
        ev.preventDefault()
        fn()
      }
      switch (ev.key) {
        case 'j':
          fire(h.onNext)
          return
        case 'k':
          fire(h.onPrevious)
          return
        case 'Enter':
          fire(h.onOpen)
          return
        case 'r':
          fire(h.onReview)
          return
        default:
          // the focused pane's head dialog owns the digits while it answers
          if (/^[1-9]$/.test(ev.key) && h.onDigit && !dialogDigitsClaimed()) {
            ev.preventDefault()
            h.onDigit(Number(ev.key))
          }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [ref])
}
