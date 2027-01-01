import { Navigate, Route, Routes, useLocation, useSearchParams } from 'react-router'
import type { ReactElement } from 'react'

import { useAuth } from './providers/auth'
import { mobileLayout, useMediaQuery } from './ui/useMediaQuery'
import AppShell from './shell/AppShell'
import MobileShell from './mobile/MobileShell'
import MobileHome from './mobile/MobileHome'
import MobileSessionScreen from './mobile/MobileSessionScreen'
import MobileSettings from './mobile/MobileSettings'
import EndedSessionScreen from './mobile/EndedSessionScreen'
import { WorkspaceDeepLink } from './mobile/WorkspaceDeepLink'
import { settingsRoute } from './mobile/switcher'
import BootstrapScreen from './screens/BootstrapScreen'
import JobsHome from './screens/JobsHome'
import LoginScreen, { fromLocation } from './screens/LoginScreen'
import RecoveryScreen from './screens/RecoveryScreen'
import RunsHistory from './screens/RunsHistory'
import SessionView from './session/SessionView'
import SessionsHome from './screens/SessionsHome'
import WorkspaceRoute from './screens/WorkspaceRoute'
import { workspaceRoutes } from './state/routes'

// AuthGate owns every route, signed in or not. The pre-auth states stand
// alone: bootstrap before any password exists, the login form at /login while
// anon, and a redirect to /login that keeps the current path and query so an
// expired session returns where it started. A startup recovery in progress
// replaces the shell with its rebuild screen on every device, since held
// chains must not race a manual resume from the roster. Once signed in, the
// manifest's new-session shortcut redirects to the layout's launcher.
//
// Two chrome variants host the same route ideas. Desktop keeps the pane-capable
// bar, mobile swaps in its own routes (launcher and switcher as
// the root view, a compact single-session screen, full-screen settings, and a
// read-only transcript for ended sessions.
export default function AuthGate(): ReactElement {
  const { status, recovery } = useAuth()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const mobile = useMediaQuery(mobileLayout)

  if (status === 'loading') {
    return <div className="auth-screen muted">Loading…</div>
  }
  if (status === 'bootstrap') {
    return <BootstrapScreen />
  }
  if (status === 'anon') {
    // /login is the one anon surface, every other path redirects to it with
    // the target stashed in state so sign-in returns where it started
    if (location.pathname === '/login') {
      return <LoginScreen />
    }
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />
  }
  if (recovery === 'pending' || recovery === 'resuming') {
    return <RecoveryScreen />
  }

  // a signed-in visitor at /login (a parallel tab logged in, or back navigation)
  // has no form to show, so the saved target or home takes over
  if (location.pathname === '/login') {
    return <Navigate to={fromLocation(location.state) || '/'} replace />
  }

  // the manifest's "New session" shortcut lands on whatever route the PWA
  // opened, so every layout funnels ?new=1 to its own launcher with the rest
  // of the location intact
  const launcherPath = mobile ? '/' : '/sessions'
  if (searchParams.get('new') === '1' && location.pathname !== launcherPath) {
    return (
      <Navigate
        to={{ pathname: launcherPath, search: searchParams.toString(), hash: location.hash }}
        replace
      />
    )
  }

  if (mobile) {
    return (
      <MobileShell>
        <Routes>
          <Route path="/" element={<MobileHome />} />
          <Route path="/s/:sessionId" element={<MobileSessionScreen />} />
          <Route path="/m/read/:sessionId" element={<EndedSessionScreen />} />
          <Route path={settingsRoute} element={<MobileSettings />} />
          <Route path="/jobs" element={<JobsHome />} />
          <Route path="/jobs/runs" element={<RunsHistory />} />
          <Route path="/jobs/:jobId" element={<JobsHome />} />
          {/* desktop deep links stay reachable: the workspace modes collapse
              into the phone's own session view, carrying their targeted
              session with them */}
          <Route path="/focused" element={<WorkspaceDeepLink />} />
          <Route path="/tile" element={<WorkspaceDeepLink />} />
          <Route path="/sessions" element={<Navigate to="/" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </MobileShell>
    )
  }

  return (
    <AppShell>
      <Routes>
        {/* the shared workspace table: root serves the persisted mode, the
            others deep-link one */}
        {workspaceRoutes.map(({ path, mode }) => (
          <Route key={path} path={path} element={<WorkspaceRoute mode={mode} />} />
        ))}
        <Route path="/sessions" element={<SessionsHome />} />
        <Route path="/s/:sessionId" element={<SessionView />} />
        <Route path="/jobs" element={<JobsHome />} />
        <Route path="/jobs/runs" element={<RunsHistory />} />
        <Route path="/jobs/:jobId" element={<JobsHome />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppShell>
  )
}
