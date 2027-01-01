import { useCallback, useState } from 'react'

interface RovingCursor {
  // cursorKey is the row the cursor rests on, null while it still follows the
  // selected session's row
  cursorKey: string | null
  cursorIndex: number
  cursor: string | null
  // byKeyboard marks the cursor outline a keyboard affordance: a pointer
  // click moves the cursor without leaving an accent outline that reads like
  // a selection
  byKeyboard: boolean
  // move aims the cursor at the row at index, a keyboard affordance
  move: (index: number) => void
  // aim sets the cursor to one row key, the flag naming what moved it
  aim: (key: string | null, byKeyboard: boolean) => void
  markPointer: () => void
  markKeyboard: () => void
}

// useRovingCursor is the rail's keyboard cursor over one row list: it rests on
// the selected session's row until moved, follows reality through the rows (a
// row no longer listed snaps the cursor to the first one, the selected session
// stays selected -- the open view never navigates or clears), and remembers
// whether the keyboard owns it.
export function useRovingCursor(
  rowKeys: readonly string[],
  selectedKey: string | null,
): RovingCursor {
  const [cursorKey, setCursorKey] = useState<string | null>(null)
  const [byKeyboard, setByKeyboard] = useState(true)
  const activeKey = cursorKey ?? selectedKey
  const cursorIndex = activeKey === null ? 0 : Math.max(0, rowKeys.indexOf(activeKey))
  const cursor = rowKeys[cursorIndex] ?? null

  const move = useCallback(
    (index: number) => {
      setByKeyboard(true)
      setCursorKey(rowKeys[index] ?? null)
    },
    [rowKeys],
  )
  const aim = useCallback((key: string | null, keyboard: boolean) => {
    setCursorKey(key)
    setByKeyboard(keyboard)
  }, [])
  const markPointer = useCallback(() => setByKeyboard(false), [])
  const markKeyboard = useCallback(() => setByKeyboard(true), [])

  return { cursorKey, cursorIndex, cursor, byKeyboard, move, aim, markPointer, markKeyboard }
}
