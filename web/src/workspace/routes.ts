import { matchPath } from 'react-router'

import type { WorkspaceMode } from './layoutProfile'

// One entry per workspace route: root serves the persisted profile mode, the
// others deep-link a mode. AuthGate registers the table and the desktop shell
// gates its chrome on the same list, so the two cannot drift.
export interface WorkspaceRouteDef {
  path: string
  mode?: WorkspaceMode
}

export const workspaceRoutes: readonly WorkspaceRouteDef[] = [
  { path: '/' },
  { path: '/focused', mode: 'focused' },
  { path: '/tile', mode: 'tile' },
]

// isWorkspaceRoute reports whether a pathname is one of the workspace routes.
// Matching follows the router's own rules, so a URL the route table accepts
// (trailing slashes, case) always gets the workspace chrome.
export function isWorkspaceRoute(pathname: string): boolean {
  return workspaceRoutes.some(({ path }) => matchPath(path, pathname) !== null)
}
