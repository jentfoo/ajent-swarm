import type { ReactElement } from 'react'

import { useWorkspace } from '../providers/workspace'
import { GroupFields } from '../workspace/GroupFields'
import { BottomSheet } from './BottomSheet'

// GroupSheet is the mobile shell of the shared group body: the workspace
// draft rendered in a bottom sheet, the same contract the desktop modal keeps
// with the controls riding their touch floors. Null while no draft is open.
export function GroupSheet(): ReactElement | null {
  const { groupDraft, setGroupDraft } = useWorkspace()
  if (groupDraft === null) return null
  const onClose = () => setGroupDraft(null)
  return (
    <BottomSheet open label="Session group" onClose={onClose}>
      <GroupFields sessionId={groupDraft.sessionId} onClose={onClose} />
    </BottomSheet>
  )
}
