import type { ReactElement } from 'react'

import { useWorkspace } from '../providers/workspace'
import { groupColorStyle } from '../ui/groups'
import { useSessionGroup } from './useSessionGroup'

// GroupChip is a named group's chip in a session header, opening the shared
// editor through the workspace draft like every other entry point. An unnamed
// group renders no chip, so headers stay clean.
export function GroupChip({ sessionId }: { sessionId: string }): ReactElement | null {
  const group = useSessionGroup(sessionId)
  const { setGroupDraft } = useWorkspace()
  if (group?.groupName === undefined) return null
  return (
    <button
      type="button"
      className="group-chip"
      style={groupColorStyle(group.groupId, group.groupColor)}
      onClick={() => setGroupDraft({ sessionId })}
    >
      {group.groupName}
    </button>
  )
}
