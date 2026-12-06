import { useSwarm } from '../providers/swarm'
import { useWorkspace } from '../providers/workspace'

// SessionGroup is one session's group facts as its listing or digest row
// carries them.
export interface SessionGroup {
  groupId: string
  groupName?: string // absent for auto-created groups
  groupColor?: number // palette index 1..8
}

// useSessionGroup resolves one session's group through its listing row, the
// digest item standing in while a live session holds no roster yet. Undefined
// for an ungrouped session or one neither source has reached.
export function useSessionGroup(sessionId: string): SessionGroup | undefined {
  const { sessions } = useSwarm()
  const { itemFor } = useWorkspace()

  const listed = sessions.find((s) => s.sessionId === sessionId)
  if (listed?.groupId !== undefined) {
    return { groupId: listed.groupId, groupName: listed.groupName, groupColor: listed.groupColor }
  }
  const item = itemFor(sessionId)
  if (item?.groupId !== undefined) {
    return { groupId: item.groupId, groupName: item.groupName, groupColor: item.groupColor }
  }
  return undefined
}
