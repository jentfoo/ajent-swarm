import type { ReactElement } from 'react'

import { ModalShell } from '../ui/ModalShell'
import { GroupFields } from './GroupFields'
import type { GroupEditor } from './useGroupEditor'

// GroupDialog is the desktop shell of the shared group body: one modal per
// workspace so session swaps never kill it mid-edit. The dot, a named header
// chip and the Group… menu entries open it through the workspace provider's
// draft; an ungrouped draft opens straight onto the picker. The editor state
// rides in from the draft surface, so a breakpoint swap never drops it.
export function GroupDialog({
  sessionId,
  editor,
  onClose,
}: {
  sessionId: string
  editor: GroupEditor
  onClose: () => void
}): ReactElement {
  return (
    <ModalShell label="Session group" showClose onClose={onClose}>
      <GroupFields sessionId={sessionId} editor={editor} onClose={onClose} />
    </ModalShell>
  )
}
