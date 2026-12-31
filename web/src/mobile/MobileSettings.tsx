import type { ReactElement } from 'react'
import { useNavigate } from 'react-router'

import { useCanGoBack } from '../hooks/useCanGoBack'
import { useAuth } from '../providers/auth'
import type { NotificationPermission } from '../providers/notifications'
import { useSwarm } from '../providers/swarm'
import { useWorkspace } from '../providers/workspace'
import { AutoGroupToggle } from '../ui/AutoGroupToggle'
import { GlobalModelSelects } from '../shell/GlobalModelSelects'

// MobileSettings is the full-screen global settings entry point: theme lives
// inside it rather than in mobile chrome, beside swarm's own settings and the
// notification permission. The per-session agent settings live on each session
// screen, so there is no session picker here. The header reuses the pushed
// screens' row: its Back pops only after in-app navigation, a cold deep link
// renders the title alone.
export default function MobileSettings(): ReactElement {
  const navigate = useNavigate()
  const canGoBack = useCanGoBack()
  const { theme, setTheme } = useSwarm()
  const { username, logout, logoutError, loggingOut } = useAuth()

  return (
    <div className="mobile-settings">
      <header className="pushed-header">
        {canGoBack && (
          <button type="button" onClick={() => navigate(-1)}>
            ← Back
          </button>
        )}
        <h2>Settings</h2>
      </header>

      <section aria-label="Appearance" className="card settings-card">
        <div className="setting-row">
          <span className="setting-label">Theme</span>
          <SegmentedToggle
            options={['dark', 'light'] as const}
            value={theme}
            onChange={setTheme}
            labels={{ dark: 'Dark', light: 'Light' }}
          />
        </div>
      </section>

      <section aria-label="Notifications" className="card settings-card">
        <NotificationRow />
      </section>

      <h3 className="section-title">Global</h3>
      <section aria-label="Global settings" className="card">
        <AutoGroupToggle />
        <GlobalModelSelects />
        <p className="muted" style={{ margin: 0, fontSize: 'var(--fs-small)' }}>
          Per-session agent settings live in each session's actions menu.
        </p>
      </section>

      <h3 className="section-title">Account</h3>
      <section aria-label="Account" className="card">
        <div className="setting-row">
          <span className="account-name">{username}</span>
          <button type="button" disabled={loggingOut} onClick={() => void logout()}>
            {loggingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
        {/* a refused sign-out keeps the session, the line says why */}
        {logoutError !== '' && (
          <p className="error-text" role="alert">
            {logoutError}
          </p>
        )}
      </section>
    </div>
  )
}

// NotificationRow reports the current permission and keeps a manual enable
// path beside it, independent of the contextual prompt. Denied permission can
// only lift through the browser's own site settings.
function NotificationRow(): ReactElement {
  const { notificationPermission: permission, requestNotifications } = useWorkspace()
  return (
    <div className="setting-row">
      <span className="setting-label">Notifications</span>
      {permission === 'default' ? (
        <>
          <span className="muted">Off</span>
          <button type="button" onClick={() => requestNotifications()}>
            Enable
          </button>
        </>
      ) : (
        <span>{permissionStatus[permission]}</span>
      )}
    </div>
  )
}

// Status text for the settled permissions, the undecided state is not a status
// at all, it carries the enable action instead.
const permissionStatus: Record<Exclude<NotificationPermission, 'default'>, string> = {
  granted: 'On',
  denied: 'Blocked in browser settings',
  unsupported: 'Not available here',
}

// SegmentedToggle is a two-option inline switch sized for thumbs.
function SegmentedToggle<T extends string>({
  options,
  value,
  onChange,
  labels,
}: {
  options: readonly T[]
  value: T
  onChange: (v: T) => void
  labels: Record<T, string>
}): ReactElement {
  return (
    <span className="segmented" role="group">
      {options.map((opt) => (
        <button
          key={opt}
          type="button"
          aria-pressed={value === opt}
          className={value === opt ? 'active' : ''}
          onClick={() => onChange(opt)}
        >
          {labels[opt]}
        </button>
      ))}
    </span>
  )
}
