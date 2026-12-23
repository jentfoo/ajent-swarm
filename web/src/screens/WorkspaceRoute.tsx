import { useEffect } from 'react'
import { Navigate, useSearchParams } from 'react-router'

import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { useWorkspace } from '../providers/workspace'
import FocusedWorkspace from '../workspace/FocusedWorkspace'
import TileWorkspace from '../workspace/TileWorkspace'
import type { WorkspaceMode } from '../workspace/layoutProfile'

// WorkspaceRoute serves the desktop workspaces: / renders the persisted mode,
// /focused and /tile deep-link a mode and persist it for next time.
export default function WorkspaceRoute({ mode }: { mode?: WorkspaceMode }) {
  const { profile, setMode } = useWorkspace()
  const [searchParams] = useSearchParams()

  useEffect(() => {
    if (mode !== undefined && profile.mode !== mode) setMode(mode)
  }, [mode, profile.mode, setMode])

  const active: WorkspaceMode = mode ?? profile.mode
  useDocumentTitle(active === 'tile' ? 'Tile workspace' : 'Focused workspace')

  // the manifest's "New session" shortcut: Sessions owns the desktop launch
  // surface, so hand the request over instead of rendering an inert workspace
  if (searchParams.get('new') === '1') {
    return <Navigate to="/sessions?new=1" replace />
  }

  return active === 'tile' ? <TileWorkspace /> : <FocusedWorkspace />
}
