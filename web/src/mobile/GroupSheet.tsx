import type { ReactElement } from 'react'

import { GroupFields } from '../workspace/GroupFields'
import type { GroupEditor } from '../workspace/useGroupEditor'
import { BottomSheet } from './BottomSheet'

// GroupSheet is the mobile shell of the shared group body: the workspace
// draft rendered in a bottom sheet, the same contract the desktop modal keeps
// with the controls riding their touch floors. The editor state rides in from
// the draft surface, so a breakpoint swap never drops it.
export function GroupSheet({
  sessionId,
  editor,
  onClose,
}: {
  sessionId: string
  editor: GroupEditor
  onClose: () => void
}): ReactElement {
  return (
    <BottomSheet open label="Session group" onClose={onClose}>
      <GroupFields sessionId={sessionId} editor={editor} onClose={onClose} />
    </BottomSheet>
  )
}
