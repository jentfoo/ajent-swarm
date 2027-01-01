import { Link, useLocation, useNavigate } from 'react-router'
import type { ReactNode } from 'react'

import { useSwarm } from '../providers/swarm'
import { useAttention } from '../providers/workspace'
import { useLayoutProfile } from '../state/layoutProfile'
import { useAuth } from '../providers/auth'
import { attendBadgeLabels, attendBadgePath } from '../state/attention'
import { isWorkspaceRoute } from '../state/routes'
import { reachableSession } from '../state/chainable'
import { BellIcon, BellOffIcon, MoonIcon, SunIcon } from '../ui/icons'
import { GlobalSettingsMenu } from './GlobalSettingsMenu'
import { ConnectionBanner } from '../ui/ConnectionBanner'

// AppShell is the desktop chrome, mounted only above the breakpoint, AuthGate
// swaps in MobileShell below it, so no phone-width branches belong here. The
// workspace mode switch (workspace routes only) and the attention badge live
// here, the theme toggle sits beside them, and the hamburger opens swarm's
// global settings, per-session agent settings ride each session's own chrome.
export default function AppShell({ children }: { children: ReactNode }) {
  const { sessions, connection, theme, setTheme } = useSwarm()
  const {
    needs,
    needsInputCount,
    notificationPermission: permission,
    requestNotifications,
  } = useAttention()
  const { profile, setMode } = useLayoutProfile()
  const auth = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  // workspace routes host the mode switch, elsewhere it would only navigate away
  const workspaceRoute = isWorkspaceRoute(location.pathname)
  // session views live at /s/, off the /sessions prefix, but light its link
  const sessionsRoute =
    location.pathname.startsWith('/sessions') || location.pathname.startsWith('/s/')
  const jobsRoute = location.pathname.startsWith('/jobs')

  const switchMode = (mode: 'focused' | 'tile') => {
    setMode(mode)
    if (mode === 'tile') {
      // tiling is a verb: every reachable session lands in its own pane
      const live = sessions.filter(reachableSession).map((s) => encodeURIComponent(s.sessionId))
      navigate(live.length > 0 ? `/tile?open=${live.join(',')}` : '/tile')
      return
    }
    navigate('/focused')
  }

  // the bell enables only, there is no mute path, so neither label claims a toggle
  const bellLabel =
    permission === 'granted' ? 'Desktop notifications are on' : 'Enable desktop notifications'

  return (
    <div className="app-shell">
      <header className="topbar">
        <nav aria-label="Primary">
          <Link
            to="/"
            className={workspaceRoute ? 'active' : ''}
            aria-current={workspaceRoute ? 'page' : undefined}
          >
            Workspace
          </Link>
          <Link
            to="/sessions"
            className={sessionsRoute ? 'active' : ''}
            aria-current={sessionsRoute ? 'page' : undefined}
          >
            Sessions
          </Link>
          <Link
            to="/jobs"
            className={jobsRoute ? 'active' : ''}
            aria-current={jobsRoute ? 'page' : undefined}
          >
            Jobs
          </Link>
        </nav>
        {workspaceRoute && (
          <div className="ws-switcher" role="group" aria-label="Workspace mode">
            <button
              type="button"
              className={profile.mode === 'focused' ? 'active' : ''}
              aria-pressed={profile.mode === 'focused'}
              onClick={() => switchMode('focused')}
            >
              Focused
            </button>
            <button
              type="button"
              className={profile.mode === 'tile' ? 'active' : ''}
              aria-pressed={profile.mode === 'tile'}
              onClick={() => switchMode('tile')}
            >
              Tile
            </button>
          </div>
        )}
        <span className="spacer" />
        {needsInputCount > 0 && (
          <button
            type="button"
            className="attend-badge"
            {...attendBadgeLabels(needsInputCount)}
            // the ranked first dialog, or /focused when no dialog backs
            // the count so a checkable review never reads as needing input
            onClick={() => navigate(attendBadgePath(needs) ?? '/focused')}
          >
            {needsInputCount}
          </button>
        )}
        {(permission === 'granted' || permission === 'default') && (
          <button
            type="button"
            className={permission === 'granted' ? 'bell on icon-btn' : 'bell icon-btn'}
            title={bellLabel}
            aria-label={bellLabel}
            onClick={() => requestNotifications()}
          >
            {permission === 'granted' ? <BellIcon /> : <BellOffIcon />}
          </button>
        )}
        <button
          type="button"
          className="icon-btn"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          aria-label="Toggle theme"
          // the glyph flips with the state, pressed carries it for AT
          aria-pressed={theme === 'dark'}
        >
          {theme === 'dark' ? <MoonIcon /> : <SunIcon />}
        </button>
        {/* swarm-level settings live here; per-session ones ride each chat */}
        <GlobalSettingsMenu />
        <span className="account-name muted">{auth.username}</span>
        {/* a refused sign-out keeps the session, the line says so beside the button */}
        {auth.logoutError !== '' && (
          <span className="error-text" role="alert">
            {auth.logoutError}
          </span>
        )}
        <button type="button" disabled={auth.loggingOut} onClick={() => void auth.logout()}>
          {auth.loggingOut ? 'Signing out…' : 'Sign out'}
        </button>
      </header>

      <ConnectionBanner connection={connection} />

      <main className={workspaceRoute ? 'content workspace-content' : 'content'}>{children}</main>
    </div>
  )
}
