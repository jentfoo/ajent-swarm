import { useAuth } from './providers/auth'
import { ChainDialog } from './workspace/ChainDialog'
import { QueueDialog } from './workspace/QueueDialog'
import { GroupDialog } from './workspace/GroupDialog'
import { GroupSheet } from './mobile/GroupSheet'
import { ChainEditorScreen } from './mobile/ChainScreens'
import { QueueScreen } from './mobile/QueueScreens'
import { mobileLayout, useMediaQuery } from './hooks/useMediaQuery'

// DraftSurfaces mounts the chain, follow-up and group editors once above the
// routes so session swaps and layout switches never unmount them mid-edit:
// the desktop modal on wide screens, the pushed screens and sheet on phones.
// The routes' auth gate covers them too, and a draft open when the session
// ended rides the workspace provider back in after the next sign-in.
export function DraftSurfaces() {
  const { status } = useAuth()
  const mobile = useMediaQuery(mobileLayout)
  if (status !== 'authed') return null
  return (
    <>
      {mobile ? <ChainEditorScreen /> : <ChainDialog />}
      {mobile ? <QueueScreen /> : <QueueDialog />}
      {mobile ? <GroupSheet /> : <GroupDialog />}
    </>
  )
}
