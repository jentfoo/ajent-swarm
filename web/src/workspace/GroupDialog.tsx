import type { ReactElement } from 'react'

import { ModalShell } from '../ui/ModalShell'
import { useWorkspace } from '../providers/workspace'
import { GroupFields } from './GroupFields'

// GroupDialog is the desktop shell of the shared group body: one modal per
// workspace so session swaps never kill it mid-edit. The dot, a named header
// chip and the Group… menu entries open it through the workspace provider's
// draft; an ungrouped draft opens straight onto the picker.
export function GroupDialog(): ReactElement | null {
  const { groupDraft, setGroupDraft } = useWorkspace()
  if (groupDraft === null) return null
  const onClose = () => setGroupDraft(null)
  return (
    <ModalShell label="Session group" showClose onClose={onClose}>
      <GroupFields sessionId={groupDraft.sessionId} onClose={onClose} />
    </ModalShell>
  )
}
