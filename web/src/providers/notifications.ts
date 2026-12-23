// Desktop notification bridge: while the tab is hidden and permission is
// granted, rising needs-input attention becomes one notification per item,
// never re-announced until the item settles and rises again. Identity is
// instance-aware: twin instances of one session announce and settle
// independently. A settled dialog closes its notification on the next digest,
// so the tray only holds live wants, and returning to the tab dismisses
// everything anyway: the workspace is the single source. raiseOnce extends the
// same one-shot guard to keyed notices beyond the digest rows, the chain
// failure notice today.
import { instanceKey } from '../workspace/attention'
import type { AttentionItem } from '../workspace/attention'

export type NotificationPermission = 'default' | 'granted' | 'denied' | 'unsupported'

// One raised notification, close withdraws it from the tray.
interface DisposableNotification {
  close(): void
}

// What the bridge wants raised: title and body carry the attention facts, tag
// keys one tray slot per instance so different sessions and twin instances
// never merge, and onclick activates the session.
export interface NotificationRequest {
  title: string
  body: string
  tag: string
  onclick: () => void
}

// What the host resolves at raise time: display names through the shared
// namer, and the click-through that focuses the app on that session.
export interface BridgeHost {
  nameFor: (sessionId: string) => string
  openSession: (sessionId: string) => void
}

export interface NotificationBridge {
  // permission reports the current grant without prompting.
  permission(): NotificationPermission
  // ensurePermission asks the user from a click, false means refused or
  // unsupported.
  ensurePermission(): Promise<boolean>
  // publish raises notifications for new needs-input items while hidden and
  // closes the ones whose dialog has settled.
  publish(items: readonly AttentionItem[], host: BridgeHost): void
  // raiseOnce announces one keyed notice, a key already raised stays quiet
  // until the bridge forgets it, the one-shot guard behind chain failure
  // notices. The same hidden and permission gates as publish apply.
  raiseOnce(key: string, req: NotificationRequest): void
  // dismissAll closes everything this bridge raised.
  dismissAll(): void
}

interface BridgeOptions {
  hidden?: () => boolean
  notify?: (req: NotificationRequest) => DisposableNotification
}

// announceKey identifies one rising item: instance-aware, so twin rows stay
// distinct and a session's next dialog rises fresh.
function announceKey(item: AttentionItem): string {
  return `${instanceKey(item.sessionId, item.pid)}:${item.dialogId ?? 'd'}`
}

function defaultNotify(req: NotificationRequest): DisposableNotification {
  const n = new Notification(req.title, { body: req.body, tag: req.tag })
  n.onclick = () => {
    req.onclick()
    n.close()
  }
  return n
}

export function createNotificationBridge(options: BridgeOptions = {}): NotificationBridge {
  const hidden = options.hidden ?? (() => document.visibilityState === 'hidden')
  const notify = options.notify ?? defaultNotify
  // Raised notifications keyed by announce key, a present key marks its item
  // announced, so it stays one notification per item until it settles.
  // dialogKeys tracks the keys publish raised, so settling closes only its
  // own notices and keyed raiseOnce notices outlive digest churn.
  const raised = new Map<string, DisposableNotification>()
  const dialogKeys = new Set<string>()

  const supported = (): boolean => 'Notification' in window && Notification !== undefined

  const closeQuietly = (n: DisposableNotification): void => {
    try {
      n.close()
    } catch {
      // A closed notification is already gone.
    }
  }

  // A raised item that left the needs-input set has settled: close its
  // notification now rather than waiting for the tab to become visible.
  const closeSettled = (items: readonly AttentionItem[]): void => {
    const live = new Set(items.filter((i) => i.kind === 'needs-input').map((i) => announceKey(i)))
    for (const key of dialogKeys) {
      if (live.has(key)) continue
      const n = raised.get(key)
      if (n === undefined) continue
      closeQuietly(n)
      raised.delete(key)
    }
    dialogKeys.clear()
    for (const key of live) dialogKeys.add(key)
  }

  return {
    permission(): NotificationPermission {
      if (!supported()) return 'unsupported'
      return Notification.permission as NotificationPermission
    },

    async ensurePermission(): Promise<boolean> {
      if (!supported()) return false
      if (Notification.permission === 'granted') return true
      if (Notification.permission === 'denied') return false
      try {
        return (await Notification.requestPermission()) === 'granted'
      } catch {
        return false // some engines reject outside strict user gestures
      }
    },

    publish(items, host) {
      if (!supported() || Notification.permission !== 'granted' || !hidden()) return
      closeSettled(items)
      for (const item of items) {
        if (item.kind !== 'needs-input') continue
        const key = announceKey(item)
        if (raised.has(key)) continue
        try {
          raised.set(
            key,
            notify({
              title: `${host.nameFor(item.sessionId)} needs input`,
              body: item.reason,
              // one tray slot per instance: a new dialog replaces its
              // predecessor's toast while twins keep separate slots
              tag: instanceKey(item.sessionId, item.pid),
              onclick: () => host.openSession(item.sessionId),
            }),
          )
          dialogKeys.add(key)
        } catch {
          // construction can fail, the unset key lets a later digest retry
        }
      }
    },

    raiseOnce(key, req) {
      if (!supported() || Notification.permission !== 'granted' || !hidden()) return
      if (raised.has(key)) return
      try {
        raised.set(key, notify(req))
      } catch {
        // construction can fail, the unset key lets a later digest retry
      }
    },

    dismissAll() {
      for (const n of raised.values()) closeQuietly(n)
      raised.clear()
    },
  }
}
