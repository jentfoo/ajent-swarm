import { useAuth } from './providers/auth'
import { useWorkspace } from './providers/workspace'
import type { ChainDraft, QueueDraft } from './providers/workspace'
import { ChainDialog } from './workspace/ChainDialog'
import { QueueDialog } from './workspace/QueueDialog'
import { GroupDialog } from './workspace/GroupDialog'
import { useChainForm } from './workspace/useChainForm'
import { useQueueFollowForm } from './workspace/useQueueFollowForm'
import { useGroupEditor } from './workspace/useGroupEditor'
import { GroupSheet } from './mobile/GroupSheet'
import { ChainEditorScreen } from './mobile/ChainScreens'
import { QueueScreen } from './mobile/QueueScreens'
import { mobileLayout, useMediaQuery } from './hooks/useMediaQuery'

// DraftSurfaces mounts the chain, follow-up and group editors once above the
// routes so session swaps and layout switches never unmount them mid-edit.
// Each surface hosts its editor state in a body that stays mounted while its
// draft is open, and only the chrome swaps at the breakpoint: the desktop
// modal on wide screens, the pushed screens and sheet on phones. The routes'
// auth gate covers them too, and a draft open when the session ended rides
// the workspace provider back in after the next sign-in.
export function DraftSurfaces() {
  const { status } = useAuth()
  if (status !== 'authed') return null
  return (
    <>
      <ChainDraftSurface />
      <QueueDraftSurface />
      <GroupDraftSurface />
    </>
  )
}

// Each surface renders nothing without its draft; the body beneath it holds
// the editor state, so the mobile/desktop pick inside changes the shell only,
// never the form.

function ChainDraftSurface() {
  const { chainDraft, setChainDraft } = useWorkspace()
  if (chainDraft === null) return null
  return <ChainDraftBody draft={chainDraft} onClose={() => setChainDraft(null)} />
}

function ChainDraftBody({ draft, onClose }: { draft: ChainDraft; onClose: () => void }) {
  const mobile = useMediaQuery(mobileLayout)
  const form = useChainForm(draft, onClose)
  return mobile ? (
    <ChainEditorScreen form={form} onClose={onClose} />
  ) : (
    <ChainDialog form={form} onClose={onClose} />
  )
}

function QueueDraftSurface() {
  const { queueDraft, setQueueDraft } = useWorkspace()
  if (queueDraft === null) return null
  return <QueueDraftBody draft={queueDraft} onClose={() => setQueueDraft(null)} />
}

function QueueDraftBody({ draft, onClose }: { draft: QueueDraft; onClose: () => void }) {
  const mobile = useMediaQuery(mobileLayout)
  // the body mounts only while a draft is open, so the launch-facts reads
  // behind the form wait for real use
  const form = useQueueFollowForm(draft, onClose)
  return mobile ? (
    <QueueScreen form={form} onClose={onClose} />
  ) : (
    <QueueDialog form={form} onClose={onClose} />
  )
}

function GroupDraftSurface() {
  const { groupDraft, setGroupDraft } = useWorkspace()
  if (groupDraft === null) return null
  return <GroupDraftBody sessionId={groupDraft.sessionId} onClose={() => setGroupDraft(null)} />
}

function GroupDraftBody({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const mobile = useMediaQuery(mobileLayout)
  const editor = useGroupEditor(sessionId)
  return mobile ? (
    <GroupSheet sessionId={sessionId} editor={editor} onClose={onClose} />
  ) : (
    <GroupDialog sessionId={sessionId} editor={editor} onClose={onClose} />
  )
}
