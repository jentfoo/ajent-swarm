import { Navigate, useSearchParams } from 'react-router'
import type { ReactElement } from 'react'

// WorkspaceDeepLink lands a desktop workspace deep link on its session: the
// focused mode's ?session= id, else the first of the tile mode's ?open= list,
// routes to the phone's single-session view, anything else collapses home.
export function WorkspaceDeepLink(): ReactElement {
  const [params] = useSearchParams()
  const session = params.get('session') ?? params.get('open')?.split(',')[0]?.trim()
  const target = session ? `/s/${encodeURIComponent(session)}` : '/'
  return <Navigate to={target} replace />
}
