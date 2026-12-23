import { BrowserRouter } from 'react-router'

import { AuthProvider } from './providers/auth'
import { LaunchToastProvider } from './providers/launchToasts'
import { SwarmProvider } from './providers/swarm'
import { WorkspaceProvider } from './providers/workspace'
import { DraftSurfaces } from './DraftSurfaces'
import AuthGate from './AuthGate'

// One component tree with two chrome variants. AuthGate owns every route,
// the pre-auth states included: bootstrap before the first password exists,
// the login form at /login once anon, the shell once signed in. The workspace
// provider carries the layout profile and the shared attention model. The
// draft surfaces mount once above the routes behind the same auth gate.
export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <SwarmProvider>
          <LaunchToastProvider>
            <WorkspaceProvider>
              <AuthGate />
              <DraftSurfaces />
            </WorkspaceProvider>
          </LaunchToastProvider>
        </SwarmProvider>
      </AuthProvider>
    </BrowserRouter>
  )
}
