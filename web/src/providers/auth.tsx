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

// anonReprobeMs paces the anonymous credential re-check, so a recovered
// service or another tab's login restores the gate without a fresh sign-in
export const anonReprobeMs = 5_000

// AuthProvider resolves the gate state from /api/me and keeps watching for
// session expiry: a fresh 401 drops back to anon so expired sessions land on
// the login screen with the current location kept. While anon the credential
// check keeps running, so a transient failure or another tab's login returns
// the device to the authenticated UI on its own.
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
  // mirrors status for the unauthorized listener, which fires from network
  // events outside the render flow
  const statusRef = useRef(status)
  useEffect(() => {
    statusRef.current = status
  }, [status])

  // checkAuth resolves the gate from one credential probe: a valid cookie
  // commits the principal and turns authed, the no-password answer moves to
  // bootstrap, any other failure leaves the gate alone, except that a gate
  // still loading falls to anon where the login screen is the safe default
  const checkAuth = useCallback(async () => {
    try {
      const me = await auth.me()
      // The bump retires 401 notices from requests dispatched before the
      // cookie landed, and re-arms a stream parked by an expired one.
      bumpAuthEpoch()
      setPrincipal({ username: me.username, home: me.home, recovery: me.recovery })
      setStatus('authed')
    } catch (err) {
      if (err instanceof ApiError && err.code === 'bootstrap_required') setStatus('bootstrap')
      else setStatus((prev) => (prev === 'loading' ? 'anon' : prev))
    }
  }, [])

  // Probes run while loading or anon: one right away, then while anon a slow
  // cadence plus one on tab return. A recovered service or another tab's
  // login turns the gate authed on its own, and the authed /login redirect
  // takes over from there.
  useEffect(() => {
    if (status !== 'loading' && status !== 'anon') return
    let busy = false
    const reprobe = () => {
      if (busy) return // one probe at a time, a hung request must not pile up
      busy = true
      void checkAuth().finally(() => {
        busy = false
      })
    }
    reprobe() // the first probe must not wait out the cadence
    const timer =
      status === 'anon'
        ? setInterval(reprobe, anonReprobeMs) // the cadence keeps watching while anon
        : null
    const onVisibility = () => {
      if (document.visibilityState === 'visible') reprobe()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      if (timer !== null) clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [status, checkAuth])

  useEffect(
    () =>
      onUnauthorized(() => {
        // An expired session surfaces anywhere, the login screen reads the
        // current location from the router to restore it afterwards. A live
        // session's end also retires the last refused sign-out, it belonged
        // to the session that just ended. The anon re-probe's own 401s carry
        // no news, so a refusal's message stays readable.
        if (statusRef.current === 'authed') setLogoutError('')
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
