import { useEffect, useRef, useState } from 'react'

import { useGroupWrites } from '../hooks/useGroupWrites'
import type { GroupWrites } from '../hooks/useGroupWrites'
import { useSessionGroup } from '../session/useSessionGroup'
import type { SessionGroup } from '../session/useSessionGroup'

// The one group editor state behind both shells: the desktop modal and the
// mobile sheet render the same body, so the name draft, the picker mode and
// the write path's toasts can never drift between surfaces.

export type GroupEditorMode = 'manage' | 'pick'

export interface GroupEditor {
  // the edited session's group facts, undefined while ungrouped
  group: SessionGroup | undefined
  mode: GroupEditorMode
  setMode: (mode: GroupEditorMode) => void
  // the name draft, committed on blur or Enter through commitName
  name: string
  setName: (v: string) => void
  commitName: () => void
  // the shared grouping write path, its toast stack included
  writes: GroupWrites
}

// useGroupEditor holds one group editor's state: mode opens on the picker for
// an ungrouped session and on the editor otherwise, and the name drafts
// locally against the server's value, so a shell swap re-renders the body
// without dropping a typed name.
export function useGroupEditor(sessionId: string): GroupEditor {
  const group = useSessionGroup(sessionId)
  const writes = useGroupWrites()

  const [mode, setMode] = useState<GroupEditorMode>(group === undefined ? 'pick' : 'manage')

  // the name drafts locally and commits on blur or Enter, empty clears.
  // Adjusting during render re-seeds an untouched input from the server's
  // value, typed text keeps its draft until it commits
  const serverName = group?.groupName ?? ''
  const [nameSeed, setNameSeed] = useState(serverName)
  const [name, setName] = useState(nameSeed)
  // the value last sent on the wire: Enter and the blur that follows it
  // commit one write, not two, until the server lands the new value. A
  // refusal clears it, so the same text can ride again
  const lastCommitted = useRef<string | undefined>(serverName)
  useEffect(() => {
    lastCommitted.current = serverName // the server caught up with the last commit
  }, [serverName])
  if (serverName !== nameSeed) {
    setNameSeed(serverName)
    if (name === nameSeed) setName(serverName)
  }

  const commitName = () => {
    const next = name.trim()
    setName(next)
    // an unchanged commit never rides the wire, clearing included, and a
    // blur following an Enter commit sends nothing twice
    if (next === lastCommitted.current || group === undefined) return
    lastCommitted.current = next
    // the refusal frees the same text, but only this attempt's record: a
    // newer commit's value stays put
    void writes.rename(group.groupId, next).then((landed) => {
      if (landed || lastCommitted.current !== next) return
      lastCommitted.current = undefined
    })
  }

  return { group, mode, setMode, name, setName, commitName, writes }
}
