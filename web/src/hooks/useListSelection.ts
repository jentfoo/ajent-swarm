import { useCallback, useEffect, useMemo, useState } from 'react'

// The one multi-selection model behind the focused rail and the sessions
// grid. A plain pick replaces the selection, ctrl/cmd toggles one row and
// anchors the next range, shift replaces the range from that anchor while the
// ctrl-picked rows outside it stay, and an add unions keys in (Select all
// visible). Selection is transient per surface: keys the roster drops are
// pruned, so a returning row never resurfaces picked.
//
// `order` is the range order the surface renders. `keep` names the keys that
// may stay selected (the whole live roster on the grid, where filters hide
// rows without dropping their selection). `rangeBetween` lets a grid compute a
// rectangular span instead of the default linear slice. `dismissSelector`
// names the rows a click inside keeps the selection for; a click elsewhere and
// outside interactive chrome clears it.

export interface ListSelectionOptions {
  rangeBetween?: (anchor: string, key: string, order: readonly string[]) => string[]
  dismissSelector?: string
}

interface SelectionState {
  picks: string[]
  range: string[]
  anchor: string | null
}

export interface ModifierEvent {
  shiftKey: boolean
  ctrlKey: boolean
  metaKey: boolean
}

export interface ListSelection {
  selectedKeys: string[]
  isSelected: (key: string) => boolean
  pick: (key: string) => void
  toggle: (key: string) => void
  extendTo: (key: string) => void
  add: (keys: readonly string[]) => void
  clear: () => void
  // modifierClick reports whether it consumed the press: shift extends the
  // range, ctrl/cmd toggles the row, a plain press is left to the surface
  modifierClick: (key: string, ev: ModifierEvent) => boolean
}

// linearRange is the default range: the inclusive slice of `order` between
// the two keys, either direction.
export function linearRange(anchor: string, key: string, order: readonly string[]): string[] {
  const from = order.indexOf(anchor)
  const to = order.indexOf(key)
  if (from < 0 || to < 0) return [key]
  return order.slice(Math.min(from, to), Math.max(from, to) + 1)
}

export function useListSelection(
  order: readonly string[],
  keep: readonly string[] = order,
  options: ListSelectionOptions = {},
): ListSelection {
  const { rangeBetween = linearRange, dismissSelector } = options
  const [state, setState] = useState<SelectionState>({ picks: [], range: [], anchor: null })

  // prune keys the roster dropped while rendering, so a returning row never
  // resurfaces picked; the keep key changes only when membership does, never
  // for a reorder or a poll's fresh array
  const keepKey = [...keep].sort().join('\u0000')
  const [prunedFor, setPrunedFor] = useState(keepKey)
  if (prunedFor !== keepKey) {
    setPrunedFor(keepKey)
    const keepSet = new Set(keep)
    setState((s) => {
      const picks = s.picks.filter((key) => keepSet.has(key))
      const range = s.range.filter((key) => keepSet.has(key))
      const anchor = s.anchor !== null && keepSet.has(s.anchor) ? s.anchor : null
      if (
        picks.length === s.picks.length &&
        range.length === s.range.length &&
        anchor === s.anchor
      ) {
        return s
      }
      return { picks, range, anchor }
    })
  }

  const selectedKeys = useMemo(() => {
    const keepSet = new Set(keep)
    return [...new Set([...state.picks, ...state.range])].filter((key) => keepSet.has(key))
  }, [state.picks, state.range, keep])

  const selectedSet = useMemo(() => new Set(selectedKeys), [selectedKeys])
  const isSelected = useCallback((key: string) => selectedSet.has(key), [selectedSet])

  const pick = useCallback((key: string) => {
    setState({ picks: [key], range: [], anchor: key })
  }, [])

  const toggle = useCallback((key: string) => {
    setState((s) => {
      const selected = new Set([...s.picks, ...s.range])
      const picks = s.picks.filter((k) => k !== key)
      const range = s.range.filter((k) => k !== key)
      return {
        picks: selected.has(key) ? picks : [...picks, key],
        range,
        anchor: key,
      }
    })
  }, [])

  const extendTo = useCallback(
    (key: string) => {
      setState((s) => {
        // an anchor the order dropped degrades to a fresh anchor on the
        // pressed row, so a filtered-away row never silently widens a range
        const anchor = s.anchor !== null && order.includes(s.anchor) ? s.anchor : key
        return { picks: s.picks, range: rangeBetween(anchor, key, order), anchor }
      })
    },
    [order, rangeBetween],
  )

  const add = useCallback((keys: readonly string[]) => {
    setState((s) => ({ ...s, picks: [...new Set([...s.picks, ...keys])] }))
  }, [])

  const clear = useCallback(() => {
    setState({ picks: [], range: [], anchor: null })
  }, [])

  const modifierClick = useCallback(
    (key: string, ev: ModifierEvent) => {
      if (ev.shiftKey) {
        extendTo(key)
        return true
      }
      if (ev.ctrlKey || ev.metaKey) {
        toggle(key)
        return true
      }
      return false
    },
    [extendTo, toggle],
  )

  useEffect(() => {
    if (dismissSelector === undefined || selectedKeys.length === 0) return
    const ignored = [
      dismissSelector,
      'button',
      'a',
      'input',
      'select',
      'textarea',
      'label',
      '[role="button"]',
      '[contenteditable="true"]',
      '[role="menu"]',
      '[role="dialog"]',
      '.pop-fade',
      '.modal-backdrop',
    ].join(', ')
    const onClick = (ev: Event) => {
      const target = ev.target
      if (!(target instanceof Element)) return
      if (target.closest(ignored) !== null) return
      clear()
    }
    document.addEventListener('click', onClick)
    return () => document.removeEventListener('click', onClick)
  }, [dismissSelector, selectedKeys.length, clear])

  return { selectedKeys, isSelected, pick, toggle, extendTo, add, clear, modifierClick }
}
