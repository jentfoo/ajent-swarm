import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { ApiError, bumpAuthEpoch, onUnauthorized } from '../api/client'
import { auth } from '../api/endpoints'
import { describeError } from '../api/errors'
import type { RecoveryState } from '../api/types'

type AuthStatus = 'loading' | 'bootstrap' | 'anon' | 'authed'

interface AuthContextValue {
  status: AuthStatus
  username?: string
  home?: string // the service host's home directory, for ~-relative paths
  // the startup recovery state while it blocks the shell (pending or
  // resuming), absent once the record settled or the operator continued
  recovery?: RecoveryState
  login: (username: string, password: string) => Promise<void>
  bootstrap: (password: string) => Promise<void>
  // logout revokes the server session and drops to anon once it landed. A
  // refused revocation keeps the session and raises logoutError instead, so
  // the device never reads as signed out while its cookie still works
  logout: () => Promise<void>
  // the last refused sign-out, empty once the next attempt starts
  logoutError: string
  // true while a sign-out is in flight, so every sign-out button stands down
  loggingOut: boolean
  // clearRecovery opens the shell after the recovery screen's Continue, so a
  // reload is not the only way past a settled record
  clearRecovery: () => void
}

const AuthContext = createContext<AuthContextValue | null>(null)

// signOutWait bounds the revocation request, so a hung service cannot hold
// the only sign-out control
export const signOutWait = 15_000

// AuthProvider resolves the gate state from /api/me once per mount and keeps
// watching for session expiry: a fresh 401 drops back to anon so expired
// sessions land on the login screen with the current location kept.
export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('loading')
  const [principal, setPrincipal] = useState<{
    username?: string
    home?: string
    recovery?: RecoveryState
  }>({})
  const [logoutError, setLogoutError] = useState('')
  const [loggingOut, setLoggingOut] = useState(false)
  // mirrors loggingOut synchronously, so an overlapping click cannot start a
  // second sign-out behind a button that has not re-rendered disabled yet
  const loggingOutRef = useRef(false)

  useEffect(() => {
    let alive = true
    auth
      .me()
      .then((me) => {
        if (!alive) return
        setStatus('authed')
        setPrincipal({ username: me.username, home: me.home, recovery: me.recovery })
      })
      .catch((err: unknown) => {
        if (!alive) return
        setStatus(
          err instanceof ApiError && err.code === 'bootstrap_required' ? 'bootstrap' : 'anon',
        )
      })
    return () => {
      alive = false
    }
  }, [])

  useEffect(
    () =>
      onUnauthorized(() => {
        // An expired session surfaces anywhere, the login screen reads the
        // current location from the router to restore it afterwards. The last
        // refused sign-out belongs to the session that just ended.
        setLogoutError('')
        setStatus((prev) => (prev === 'authed' ? 'anon' : prev))
      }),
    [],
  )

  const login = useCallback(async (username: string, password: string) => {
    setLogoutError('')
    await auth.login(username, password)
    // The cookie is set, but polls dispatched while anon may still resolve
    // 401; the bump retires their notifications before status turns authed.
    bumpAuthEpoch()
    const me = await auth.me()
    setPrincipal({ username: me.username, home: me.home, recovery: me.recovery })
    setStatus('authed')
  }, [])

  const bootstrap = useCallback(async (password: string) => {
    // Bootstrap sets the first password but issues no session, the login
    // screen takes over once the gate clears.
    try {
      await auth.bootstrap(password)
    } catch (err) {
      // A 409 means another tab set a password first, so this gate drops to
      // the login screen. Any other failure stays on the form.
      if (!(err instanceof ApiError && err.code === 'already_bootstrapped')) throw err
    }
    setStatus('anon')
  }, [])

  const logout = useCallback(async () => {
    if (loggingOutRef.current) return
    loggingOutRef.current = true
    setLoggingOut(true)
    setLogoutError('')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), signOutWait)
    try {
      await auth.logout(controller.signal)
      // only a revoked session drops the device to anon
      setPrincipal({})
      setStatus('anon')
    } catch (err) {
      // a timeout leaves the cookie live, the next attempt retries
      const text =
        (err as { name?: string } | null)?.name === 'AbortError'
          ? 'Sign out timed out. Try again.'
          : describeError(err, 'Sign out failed.')
      setLogoutError(text)
    } finally {
      clearTimeout(timer)
      loggingOutRef.current = false
      setLoggingOut(false)
    }
  }, [])

  const clearRecovery = useCallback(() => {
    setPrincipal((prev) => ({ ...prev, recovery: undefined }))
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      username: principal.username,
      home: principal.home,
      recovery: principal.recovery,
      login,
      bootstrap,
      logout,
      logoutError,
      loggingOut,
      clearRecovery,
    }),
    [
      status,
      principal.username,
      principal.home,
      principal.recovery,
      login,
      bootstrap,
      logout,
      logoutError,
      loggingOut,
      clearRecovery,
    ],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth outside AuthProvider')
  return ctx
}
