import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { ApiError, onAuthEpoch, onCredentialEnd } from '../api/client'
import { auth, fleet } from '../api/endpoints'
import { childEnded } from '../api/types'
import type { AttentionRow, SessionStatus } from '../api/types'
import { usePoll } from '../hooks/usePoll'
import { readStoredText, writeStoredText } from '../lib/storage'
import { SessionStore } from '../stream/sessionStore'
import { SwarmStream } from '../stream/swarmStream'
import type { SocketState } from '../stream/swarmStream'
import { chromeColors } from './theme'
import type { Theme } from './theme'

// Discovery and digest cadences: fast enough that launches, exits and queue
// rows read live, slow enough to stay invisible on the wire. The digest keeps
// a slower background cadence for hidden tabs.
const pollSessionsMs = 2_000
const pollAttentionMs = 2_500
// Both polls keep a slower background cadence while hidden: discovery must
// still notice launches so tracking stays complete, and the digest raises
// dialogs for notifications.
const pollBackgroundMs = 30_000

// Debounce for stream-driven digest refreshes: turn boundaries land several
// frames in quick succession, so the burst coalesces into one fetch.
const digestRefreshMs = 150

interface SwarmContextValue {
  stream: SwarmStream
  store: SessionStore
  sessions: SessionStatus[]
  // True once one discovery reply committed, so an empty roster can be told
  // apart from one still loading.
  sessionsLoaded: boolean
  attention: AttentionRow[]
  connection: SocketState
  theme: Theme
  setTheme: (theme: Theme) => void
  // refreshSessions forces the discovery poll, label edits use it so rows
  // re-render without waiting out the cadence.
  refreshSessions: () => Promise<void>
  // refreshAttention forces the digest poll, acknowledgments use it so settled
  // rows drop now instead of waiting out the cadence.
  refreshAttention: () => Promise<void>
}

const SwarmContext = createContext<SwarmContextValue | null>(null)

// Poll refresher with a staleness guard: overlapping replies can resolve out
// of order, so only the newest one commits and a superseded latecomer drops.
// A `same` predicate keeps the previous array identity when the fresh rows are
// equal, so cadence ticks that changed nothing never re-render the tree.
function useNewestPoll<T>(
  load: () => Promise<T[]>,
  commit: (rows: T[]) => void,
  same?: (prev: T[], rows: T[]) => boolean,
) {
  const pollSeq = useRef(0)
  const prevRef = useRef<T[] | null>(null)
  return useCallback(async () => {
    const seq = ++pollSeq.current
    try {
      const rows = await load()
      if (seq !== pollSeq.current) return // a newer poll superseded this reply
      if (same !== undefined && prevRef.current !== null && same(prevRef.current, rows)) return
      prevRef.current = rows
      commit(rows)
    } catch {
      // Poll failures surface through the connection banner and next tick.
    }
  }, [load, commit, same])
}

// sameRows compares two wire listings shallowly, row by row and key by key:
// the polls' rows are flat objects, so Object.is over each own key decides.
function sameRows<T extends object>(prev: readonly T[], rows: readonly T[]): boolean {
  if (prev.length !== rows.length) return false
  return rows.every((row, i) => {
    const old = prev[i]
    if (old === undefined) return false
    const oldKeys = Object.keys(old)
    const keys = Object.keys(row)
    if (oldKeys.length !== keys.length) return false
    return keys.every((k) => Object.is(old[k as keyof T], row[k as keyof T]))
  })
}

// SwarmProvider owns app-wide state: the one multiplexed stream connection
// and the session state store, the discovery and attention polls feeding
// badges and the focus queue, and the theme persisted in localStorage.
export function SwarmProvider({ children }: { children: ReactNode }) {
  // One stream per provider, StrictMode's simulated remount only disconnects
  // it, and a fresh subscribe reconnects on demand. Failed upgrades carry no
  // status the browser can read, so the probe runs through the shared client:
  // its 401 both parks the reconnect loop and drops auth to the login screen.
  const [stream] = useState(
    () =>
      new SwarmStream({
        authProbe: async () => {
          try {
            await auth.me()
            return true
          } catch (err) {
            // a network failure names no credential verdict, keep retrying
            return !(err instanceof ApiError && err.status === 401)
          }
        },
      }),
  )
  useEffect(() => () => stream.disconnect(), [stream])
  // The store owns every session's reconciled state and warm subscriptions.
  const [store] = useState(() => new SessionStore(stream))
  useEffect(() => () => store.dispose(), [store])

  const [sessions, setSessions] = useState<SessionStatus[]>([])
  // Latches on the first committed roster and never clears: later failed polls
  // keep serving the last known rows.
  const [sessionsLoaded, setSessionsLoaded] = useState(false)
  const [attention, setAttention] = useState<AttentionRow[]>([])
  // First paint claims connecting: connect() runs after mount, so a fresh page
  // must not flash lost for a connection it never held.
  const [connection, setConnection] = useState<SocketState>('connecting')

  useEffect(
    () => stream.onConnectionChange(() => setConnection(stream.connectionState())),
    [stream],
  )
  // Connect eagerly so the banner tracks the real socket even before a view
  // subscribes, runs after the listener above to catch its transitions.
  useEffect(() => stream.connect(), [stream])
  // A fresh cookie re-arms a stream parked by an expired one, and connect()
  // is a no-op while a socket already lives. The epoch fires on each
  // confirmed credential: a login, or the anon re-probe restoring a session
  // another tab landed, so this stays independent of the auth React context.
  useEffect(() => onAuthEpoch(() => stream.connect()), [stream])
  // An ended credential drops the stream, the upgrade authenticated once.
  // Only the epoch hook above re-arms it.
  useEffect(() => onCredentialEnd(() => stream.disconnect()), [stream])

  const onSessions = useCallback((rows: SessionStatus[]) => {
    setSessions(rows)
    setSessionsLoaded(true)
  }, [])
  // an unchanged listing keeps its array identity, so useSwarm() consumers
  // skip the re-render (see sameRows)
  const refreshSessions = useNewestPoll(fleet.sessions, onSessions, sameRows)
  const refreshAttention = useNewestPoll(fleet.attention, setAttention, sameRows)

  usePoll(() => void refreshSessions(), pollSessionsMs, pollBackgroundMs)
  // The digest keeps a slow background cadence so hidden tabs still raise
  // notifications, everything else stays visible-only.
  usePoll(() => void refreshAttention(), pollAttentionMs, pollBackgroundMs)

  // Track every live session so dialog and turn-end frames refresh the digest
  // for unviewed sessions too: a hidden tab clears its title badge off events
  // instead of waiting out throttled timers. Tracked entries skip snapshots.
  // Ended rows stay out: a dead session serves no frames, and dropping it
  // clears the stream's retry budget for a later relaunch of the same id. A
  // relaunch re-lists the row, and trackAll re-arms the held stream in reply.
  useEffect(() => {
    if (sessionsLoaded)
      store.trackAll(sessions.filter((s) => !childEnded(s.state)).map((s) => s.sessionId))
  }, [store, sessions, sessionsLoaded])

  // The chat pane updates straight off the stream, so the digest poll alone
  // leaves the focus queue re-sorting seconds behind what the user just saw.
  // Frames that move a session between queues (a dialog answered, a turn
  // started or ended) refresh the digest right away, keeping the rail in
  // step with the chat, unrelated transcript churn still rides the poll.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const unsub = store.onDigestChange(() => {
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        void refreshAttention()
      }, digestRefreshMs)
    })
    return () => {
      unsub()
      if (timer !== null) clearTimeout(timer)
    }
  }, [store, refreshAttention])

  // theme degrades to the preferred scheme when storage is unreadable. The
  // key predates the versioned naming and stays unversioned: index.html's
  // pre-paint script reads it too, a rename must change both. The raw string
  // helpers keep the value unquoted for that script.
  const [theme, setThemeState] = useState<Theme>(() => {
    const stored = readStoredText('swarm.theme')
    if (stored === 'dark' || stored === 'light') return stored
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
  })

  // index.html's head script applied this value before first paint, the
  // effect owns runtime changes, persistence and installed-chrome color.
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    writeStoredText('swarm.theme', theme) // persisting preferences is best effort
    // installed web app chrome follows the in-app setting, not just prefers-
    // color-scheme, so add-to-home-screen keeps one consistent surface
    const meta = document.querySelector('meta[data-theme-color]')
    meta?.setAttribute('content', chromeColors[theme])
  }, [theme])

  const value = useMemo<SwarmContextValue>(
    () => ({
      stream,
      store,
      sessions,
      sessionsLoaded,
      attention,
      connection,
      theme,
      setTheme: setThemeState,
      refreshSessions,
      refreshAttention,
    }),
    [
      stream,
      store,
      sessions,
      sessionsLoaded,
      attention,
      connection,
      theme,
      refreshSessions,
      refreshAttention,
    ],
  )

  return <SwarmContext.Provider value={value}>{children}</SwarmContext.Provider>
}

export function useSwarm(): SwarmContextValue {
  const ctx = useContext(SwarmContext)
  if (!ctx) throw new Error('useSwarm outside SwarmProvider')
  return ctx
}
