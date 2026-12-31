// One multiplexed WebSocket to /api/stream shared by every view. Browsers
// allow only a handful of connections per origin under HTTP/1.1, so tiling
// must fit the budget: subscriptions are reference counted per session id,
// two views of one session hold one subscription.
//
// The client carries heartbeat awareness (a stalled socket closes and
// reconnects), exponential backoff between attempts, and an immediate resync
// when the tab becomes visible again, since backgrounded mobile tabs drop
// sockets and throttle timers. A child coming back online resyncs too: a
// replacement instance renumbers seq from one, so held state needs a fresh
// init. An exited session keeps its seat off the wire across reconnects,
// and rejoin re-arms it once the roster lists the same id again.
import { childEnded, ChildState } from '../api/types'
import type { ServerFrame } from '../api/types'

export type SocketState = 'connecting' | 'open' | 'closed' | 'unauthorized'

// Per-session phase. Ended versus lost is distinguished by the backend's
// child/exit facts: a clean exit announces itself, everything else that stops
// delivery reads as lost.
export type SessionPhase = 'connecting' | 'live' | 'resyncing' | 'ended' | 'lost'

// SocketLike is the slice of WebSocket the client drives, tests inject a mock.
// The handler signatures mirror lib.dom's own so a real WebSocket satisfies
// it structurally without casts.
interface SocketLike {
  send(data: string): void
  close(): void
  onopen: ((this: WebSocket, ev: Event) => unknown) | null
  onmessage: ((this: WebSocket, ev: MessageEvent) => unknown) | null
  onclose: ((this: WebSocket, ev: CloseEvent) => unknown) | null
  onerror: ((this: WebSocket, ev: Event) => unknown) | null
}

interface SwarmStreamOptions {
  url?: string // default: ws(s)://<location.host>/api/stream
  socketFactory?: (url: string) => SocketLike // injectable for tests
  backoffBaseMs?: number
  backoffMaxMs?: number
  jitter?: boolean // randomized backoff spread, off in tests
  staleAfterMs?: number // no frame for this long closes the socket
  authProbe?: () => Promise<boolean> // true while the credential still works
}

type FrameListener = (frame: ServerFrame) => void

const defaultStaleAfterMs = 75_000 // heartbeats ride every 20s; allow two misses

// A subscribe or sync refused with a subscription-level error retries on
// this backoff while any view still holds the session, then gives up as lost.
export const resubscribeBaseMs = 500
export const resubscribeMaxMs = 5_000
const resubscribeMaxAttempts = 12 // about a minute of trying before 'lost'

// Error codes meaning our wire subscription is absent or was refused, so the
// subscribe frame goes out again under the backoff: a session the fleet does
// not track yet (unknown_session), a Subscribe failure worth retrying
// (subscribe_failed), and a sync naming no live subscription
// (not_subscribed). Anything else names no recoverable subscription state.
const resubscribeCodes = new Set(['unknown_session', 'subscribe_failed', 'not_subscribed'])

export class SwarmStream {
  private readonly url: string
  private readonly makeSocket: (url: string) => SocketLike
  private readonly backoffBaseMs: number
  private readonly backoffMaxMs: number
  private readonly jitter: boolean
  private readonly staleAfterMs: number
  private readonly authProbe?: () => Promise<boolean>

  private socket: SocketLike | null = null
  private socketStateValue: SocketState = 'closed'
  private connListeners = new Set<() => void>()

  // session -> callback -> live registrations, a session stays subscribed
  // while any registration remains
  private listeners = new Map<string, Map<FrameListener, number>>()
  private noticeListeners = new Set<FrameListener>()
  // only sessions with remaining subscribers, setPhase holds the invariant
  private phases = new Map<string, SessionPhase>()
  private phaseListeners = new Map<string, Set<() => void>>()

  private retryAttempt = 0
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  // Bumped on disconnect, a reconnect's post-probe continuation compares and
  // aborts so a late verdict cannot undo the cleanup.
  private disconnectEpoch = 0
  // Seat generation: bumped whenever every wire seat dies, so a phase stamped
  // under an older generation names a seat a reconnect dropped, see rejoin.
  private socketEpoch = 0
  private phaseEpochs = new Map<string, number>()
  private watchdog: ReturnType<typeof setInterval> | null = null
  private lastFrameAt = 0
  // per-session resubscribe backoff after a refused subscribe
  private resubTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private resubAttempts = new Map<string, number>()

  constructor(opts: SwarmStreamOptions = {}) {
    this.url = opts.url ?? defaultStreamURL()
    this.makeSocket = opts.socketFactory ?? ((u) => new WebSocket(u))
    this.backoffBaseMs = opts.backoffBaseMs ?? 500
    this.backoffMaxMs = opts.backoffMaxMs ?? 8_000
    this.jitter = opts.jitter ?? true
    this.staleAfterMs = opts.staleAfterMs ?? defaultStaleAfterMs
    this.authProbe = opts.authProbe
  }

  // --- public surface ---

  // subscribe registers one view on a session's frames. Repeat subscriptions
  // reference count, the wire sees one subscribe until the last view leaves.
  // The returned cleanup retires exactly one registration, so two views may
  // safely share one callback.
  subscribe(sessionId: string, onFrame: FrameListener): () => void {
    let counts = this.listeners.get(sessionId)
    if (!counts) {
      counts = new Map()
      this.listeners.set(sessionId, counts)
      // First view of the session: join it on the wire unless a reconnect is
      // already queued to carry every ref'd session.
      if (this.isOpen()) {
        this.sendFrame({ type: 'subscribe', sessionId })
        this.setPhase(sessionId, 'connecting')
      } else {
        this.ensureSocket()
      }
    }
    counts.set(onFrame, (counts.get(onFrame) ?? 0) + 1)

    let retired = false
    return () => {
      if (retired) return // one cleanup retires one registration
      retired = true
      const current = this.listeners.get(sessionId)
      if (!current) return // already fully unsubscribed
      const held = current.get(onFrame) ?? 0
      // a surviving view may share the callback, drop only this registration
      if (held > 1) current.set(onFrame, held - 1)
      else current.delete(onFrame)
      if (current.size > 0) return // other registrations still hold the session
      // Nothing may outlive the leave: frames queued behind the unsubscribe
      // still arrive and must find no session state to land on.
      this.listeners.delete(sessionId)
      this.phases.delete(sessionId)
      this.phaseEpochs.delete(sessionId)
      this.phaseListeners.delete(sessionId)
      // A reopened view starts over: fresh budget for its subscribe retries.
      this.resubAttempts.delete(sessionId)
      this.cancelResubscribe(sessionId)
      if (this.isOpen()) this.sendFrame({ type: 'unsubscribe', sessionId })
    }
  }

  // connect opens the shared socket eagerly so the global connection banner
  // reflects reality before any view subscribes, later subscribes ride it. It
  // also re-arms a stream parked unauthorized, say after another login.
  connect(): void {
    if (this.socket !== null) return
    this.retryAttempt = 0
    this.ensureSocket()
  }

  // resync asks the backend to re-push one session's init, rebuilding state in
  // place without dropping other subscriptions. An ended session holds its
  // final view, there is nothing left to rebuild.
  resync(sessionId: string): void {
    if (!this.listeners.has(sessionId)) return
    if (this.phases.get(sessionId) === 'ended') return
    if (this.isOpen()) this.sendFrame({ type: 'sync', sessionId })
  }

  // rejoin re-arms one held session the roster lists again: an earlier exit
  // keeps the seat off the wire across reconnects, so a relaunch under the
  // same id must lift it. A seat the current socket still carries waits for
  // the fleet's rebind instead, and a genuinely dead session's roster row
  // never returns to ask.
  rejoin(sessionId: string): void {
    if (!this.listeners.has(sessionId)) return
    if (this.phases.get(sessionId) !== 'ended') return
    if ((this.phaseEpochs.get(sessionId) ?? 0) >= this.socketEpoch) return
    this.cancelResubscribe(sessionId)
    this.resubAttempts.delete(sessionId) // the relaunch is a fresh run, spent retries do not carry
    this.setPhase(sessionId, 'connecting')
    if (this.isOpen()) {
      this.sendFrame({ type: 'subscribe', sessionId })
    } else if (this.socket === null && this.socketStateValue !== 'unauthorized') {
      this.ensureSocket() // an unauthorized park lifts only through connect()
    }
  }

  connectionState(): SocketState {
    return this.socketStateValue
  }

  sessionPhase(sessionId: string): SessionPhase {
    return this.phases.get(sessionId) ?? 'connecting'
  }

  onConnectionChange(cb: () => void): () => void {
    this.connListeners.add(cb)
    return () => this.connListeners.delete(cb)
  }

  // onNotice registers one listener on broadcast frames no session carries,
  // today the automatic directory group an adopted external joins. Every open
  // browser hears it: no single view owns the session it names.
  onNotice(cb: FrameListener): () => void {
    this.noticeListeners.add(cb)
    return () => {
      this.noticeListeners.delete(cb)
    }
  }

  onSessionPhaseChange(sessionId: string, cb: () => void): () => void {
    let set = this.phaseListeners.get(sessionId)
    if (!set) {
      set = new Set()
      this.phaseListeners.set(sessionId, set)
    }
    set.add(cb)
    return () => {
      set.delete(cb)
      if (set.size === 0 && !this.listeners.has(sessionId)) this.phaseListeners.delete(sessionId)
    }
  }

  // disconnect tears the socket and timers down while keeping the client usable, a later
  // subscribe reconnects on demand. A reconnect awaiting its auth probe is abandoned,
  // nothing reopens after cleanup. Used by provider cleanup.
  disconnect(): void {
    this.disconnectEpoch += 1
    this.socketEpoch += 1 // every wire seat just died, see rejoin
    document.removeEventListener('visibilitychange', this.handleVisibility)
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    for (const timer of this.resubTimers.values()) clearTimeout(timer)
    this.resubTimers.clear()
    this.resubAttempts.clear()
    if (this.watchdog !== null) {
      clearInterval(this.watchdog)
      this.watchdog = null
    }
    // The close handler sees a stale socket and stays quiet.
    const ws = this.socket
    this.socket = null
    ws?.close()
  }

  // --- internals ---

  private isOpen(): boolean {
    return this.socketStateValue === 'open'
  }

  private setState(state: SocketState) {
    if (this.socketStateValue === state) return
    this.socketStateValue = state
    for (const cb of this.connListeners) cb()
  }

  private ensureSocket() {
    if (this.socket !== null) return
    // the visibility handler only matters once a socket exists, registering
    // here keeps an unused instance (a StrictMode discard) off the document
    document.addEventListener('visibilitychange', this.handleVisibility)
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    this.setState('connecting')
    const ws = this.makeSocket(this.url)
    this.socket = ws

    ws.onopen = () => {
      if (ws !== this.socket) return
      this.lastFrameAt = Date.now()
      this.retryAttempt = 0
      this.setState('open')
      // Re-join every ref'd session, a fresh socket knows no subscriptions.
      for (const sessionId of this.listeners.keys()) {
        if (this.phases.get(sessionId) === 'ended') continue // an exit holds, rejoin re-arms it
        this.sendFrame({ type: 'subscribe', sessionId })
        if (!this.phases.has(sessionId)) this.setPhase(sessionId, 'connecting')
        else this.setPhase(sessionId, 'resyncing') // state exists; init will replace it
      }
      if (this.watchdog === null) {
        this.watchdog = setInterval(this.checkStale, Math.min(this.staleAfterMs / 3, 5_000))
      }
    }

    ws.onmessage = (ev: MessageEvent) => {
      if (ws !== this.socket) return
      this.lastFrameAt = Date.now()
      let frame: ServerFrame
      try {
        frame = JSON.parse(String(ev.data)) as ServerFrame
      } catch {
        return // a malformed frame never takes the connection down
      }
      this.route(frame)
    }

    ws.onclose = () => {
      if (ws !== this.socket) return
      this.socket = null
      this.socketEpoch += 1 // every wire seat just died, see rejoin
      this.setState('closed')
      if (this.watchdog !== null) {
        clearInterval(this.watchdog)
        this.watchdog = null
      }
      // Held state is stale until the next init, keep it visible while we retry.
      for (const sessionId of this.listeners.keys()) {
        if (this.phases.get(sessionId) === 'ended') continue // an exit outlives socket churn
        this.setPhase(sessionId, this.phases.has(sessionId) ? 'resyncing' : 'connecting')
      }
      this.scheduleReconnect()
    }

    ws.onerror = () => {
      // The close event follows, nothing to do beyond keeping state coherent.
    }
  }

  private scheduleReconnect() {
    if (this.retryTimer !== null) return
    const exp = Math.min(this.backoffBaseMs * 2 ** this.retryAttempt, this.backoffMaxMs)
    const spread = this.jitter ? Math.random() * this.backoffBaseMs : 0
    this.retryAttempt += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.reconnect()
    }, exp + spread)
  }

  // reconnect opens the next socket, unless a refused credential probe parks
  // the stream: a failed upgrade carries no status the browser can read, so
  // the auth verdict rides a side channel instead of retrying forever. Only
  // connect() leaves the parked state.
  private async reconnect(): Promise<void> {
    const epoch = this.disconnectEpoch
    const authorized = await this.authVerdict()
    // A disconnect during the probe retires the attempt: no socket, timer, or
    // listener may appear after cleanup, only connect() or subscribe() re-arms.
    if (epoch !== this.disconnectEpoch) return
    if (!authorized) {
      // A socket may have opened while the probe ran, never park an open one.
      if (this.socket === null && this.retryTimer === null) {
        this.setState('unauthorized')
      }
      return
    }
    this.ensureSocket()
  }

  // authVerdict asks the credential probe; a probe that cannot answer, say
  // because the service itself is down, names no verdict and keeps retrying.
  private async authVerdict(): Promise<boolean> {
    if (this.authProbe === undefined) return true
    try {
      return await this.authProbe()
    } catch {
      return true
    }
  }

  private checkStale = () => {
    if (!this.isOpen() || this.lastFrameAt === 0) return
    // Backgrounded tabs throttle timers, so a late check is normal, only real
    // staleness closes the socket, and close drives reconnect.
    if (Date.now() - this.lastFrameAt > this.staleAfterMs) {
      this.socket?.close()
    }
  }

  private handleVisibility = () => {
    if (document.visibilityState !== 'visible') return
    if (this.isOpen()) {
      // Backgrounded tabs miss frames, every held view resnapshots at once.
      for (const sessionId of this.listeners.keys()) {
        this.resync(sessionId)
      }
      return
    }
    // A closed socket reconnects immediately instead of waiting out backoff,
    // an unauthorized one stays parked until connect() re-arms it.
    if (this.socket === null && this.socketStateValue !== 'unauthorized') {
      if (this.retryTimer !== null) clearTimeout(this.retryTimer)
      this.retryTimer = null
      this.retryAttempt = 0
      this.ensureSocket()
    }
  }

  private sendFrame(frame: { type: string; sessionId?: string }) {
    if (!this.isOpen() || !this.socket) return
    try {
      this.socket.send(JSON.stringify(frame))
    } catch {
      // Send failures surface through close, reconnect resubscribes.
    }
  }

  private route(frame: ServerFrame) {
    switch (frame.type) {
      case 'heartbeat':
        return
      case 'event':
        this.dispatch(frame.sessionId, frame)
        return
      case 'init': {
        this.resubAttempts.delete(frame.sessionId)
        this.cancelResubscribe(frame.sessionId) // a live init means we got in
        this.setPhase(frame.sessionId, 'live')
        this.dispatch(frame.sessionId, frame)
        return
      }
      case 'child': {
        if (childEnded(frame.state)) {
          // an exit ends the run: drop the retry budget, a relaunch starts over
          this.resubAttempts.delete(frame.sessionId)
          this.cancelResubscribe(frame.sessionId)
        }
        if (frame.state === ChildState.Exited) this.setPhase(frame.sessionId, 'ended')
        else if (frame.state === ChildState.Gone) this.setPhase(frame.sessionId, 'lost')
        else if (frame.state === ChildState.Reconnecting) {
          this.setPhase(frame.sessionId, 'resyncing')
        } else if (
          frame.state === ChildState.Online &&
          this.sessionPhase(frame.sessionId) !== 'live'
        ) {
          // A redial greets only new subscribers while the replacement
          // renumbers seq from one, so the held watermark would drop every
          // event it emits: pull a fresh init to reset both.
          this.resync(frame.sessionId)
        }
        this.dispatch(frame.sessionId, frame)
        return
      }
      case 'notice':
        for (const cb of [...this.noticeListeners]) cb(frame)
        return
      case 'error': {
        // A refused subscribe or sync means the wire subscription is gone
        // while a view still holds the session: retry under backoff, so a
        // session the fleet does not track yet (a just-resumed child) joins
        // as soon as its actor appears.
        if ('sessionId' in frame && typeof frame.sessionId === 'string') {
          if (resubscribeCodes.has(frame.code)) this.scheduleResubscribe(frame.sessionId)
          this.dispatch(frame.sessionId, frame)
        }
        return
      }
      default:
        return // a malformed or unknown frame, nothing to route
    }
  }

  private dispatch(sessionId: string, frame: ServerFrame) {
    const counts = this.listeners.get(sessionId)
    if (!counts) return
    for (const listener of counts.keys()) listener(frame)
  }

  // scheduleResubscribe re-sends one session's subscribe after a backoff, so a
  // refused or retired subscription rejoins as soon as the fleet can serve it.
  // Exhausted attempts mark the phase lost, an ended session never retries.
  private scheduleResubscribe(sessionId: string): void {
    if (!this.listeners.has(sessionId)) return
    if (this.phases.get(sessionId) === 'ended') return // definitive end, stops retrying
    const attempt = this.resubAttempts.get(sessionId) ?? 0
    if (attempt >= resubscribeMaxAttempts) {
      this.setPhase(sessionId, 'lost')
      return
    }
    this.resubAttempts.set(sessionId, attempt + 1)
    this.cancelResubscribe(sessionId)
    const wait = Math.min(resubscribeBaseMs * 2 ** attempt, resubscribeMaxMs)
    const timer = setTimeout(() => {
      this.resubTimers.delete(sessionId)
      if (!this.listeners.has(sessionId)) return
      this.setPhase(sessionId, 'connecting')
      this.sendFrame({ type: 'subscribe', sessionId })
    }, wait)
    this.resubTimers.set(sessionId, timer)
  }

  private cancelResubscribe(sessionId: string): void {
    const timer = this.resubTimers.get(sessionId)
    if (timer !== undefined) clearTimeout(timer)
    this.resubTimers.delete(sessionId)
  }

  // A phase exists only while a view holds the session: frames queued behind
  // a last unsubscribe still arrive, and one that recreated 'ended' would
  // suppress a later subscriber's rejoin after a drop.
  private setPhase(sessionId: string, phase: SessionPhase) {
    if (!this.listeners.has(sessionId)) return
    if (this.phases.get(sessionId) === phase) return
    this.phases.set(sessionId, phase)
    this.phaseEpochs.set(sessionId, this.socketEpoch)
    const cbs = this.phaseListeners.get(sessionId)
    if (cbs) for (const cb of [...cbs]) cb()
  }
}

function defaultStreamURL(): string {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  return `${proto}://${location.host}/api/stream`
}
