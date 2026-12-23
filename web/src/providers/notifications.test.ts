import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createNotificationBridge } from './notifications'
import type { NotificationRequest } from './notifications'
import type { AttentionItem } from '../workspace/attention'

// The bridge is driven with an injected notify so the tests never touch the
// real Notification API: only needs-input items announce, only while hidden,
// each one announces exactly once until dismissed, and a settled dialog
// closes its own notification.
function item(overrides: Partial<AttentionItem> & { sessionId: string }): AttentionItem {
  return {
    kind: 'needs-input',
    reason: 'allow write?',
    since: 1,
    pid: 1,
    dialogId: 5,
    running: false,
    parked: false,
    ...overrides,
  }
}

interface Raised {
  req: NotificationRequest
  closed: boolean
}

// jsdom ships no Notification, a granted stand-in that records every
// construction unlocks the publish path and covers the default wiring.
class StubNotification {
  static permission = 'granted'
  closed = false
  onclick: ((ev: Event) => void) | null = null
  constructor(
    public title: string,
    public options: { body?: string; tag?: string },
  ) {
    instances.push(this)
  }
  close() {
    this.closed = true
  }
}

let hidden: boolean
let raised: Raised[]
let opened: string[]
let names: Record<string, string>
let instances: StubNotification[]

describe('notification bridge', () => {
  beforeEach(() => {
    hidden = true
    raised = []
    opened = []
    names = {}
    instances = []
    vi.stubGlobal('Notification', StubNotification)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function bridge() {
    return createNotificationBridge({
      hidden: () => hidden,
      notify: (req) => {
        const entry: Raised = { req, closed: false }
        raised.push(entry)
        return {
          close() {
            entry.closed = true
          },
        }
      },
    })
  }

  // the host an app supplies: display names plus the click-through
  function host() {
    return {
      nameFor: (id: string) => names[id] ?? id,
      openSession: (id: string) => {
        opened.push(id)
      },
    }
  }

  it('announces new needs-input items once while hidden', () => {
    const b = bridge()
    names = { s1: 'Frontend', s2: 'Backend' }
    const items = [item({ sessionId: 's1' }), item({ sessionId: 's2', reason: 'pick one' })]

    b.publish(items, host())
    expect(raised).toHaveLength(2)
    expect(raised[0].req).toMatchObject({
      title: 'Frontend needs input',
      body: 'allow write?',
      tag: 's1:1',
    })
    // distinct tags keep different sessions from merging in the tray
    expect(raised[1].req).toMatchObject({ title: 'Backend needs input', tag: 's2:1' })

    b.publish(items, host()) // same items stay quiet
    expect(raised).toHaveLength(2)

    // a new dialog on a known session announces again, one tray slot per tag
    b.publish([item({ sessionId: 's1', dialogId: 6 })], host())
    expect(raised).toHaveLength(3)
    expect(raised[2].req.tag).toBe('s1:1')
  })

  it('activating a notification opens that session', () => {
    const b = bridge()

    b.publish([item({ sessionId: 's1' })], host())
    raised[0].req.onclick()

    expect(opened).toEqual(['s1'])
  })

  it('closes a settled dialog and re-announces when it rises again', () => {
    const b = bridge()
    b.publish([item({ sessionId: 's1' }), item({ sessionId: 's2' })], host())
    expect(raised.map((r) => r.closed)).toEqual([false, false])

    // s1 settled (its turn moved on to review): only its notification closes
    b.publish(
      [
        item({ sessionId: 's2' }),
        item({ sessionId: 's1', kind: 'needs-review', dialogId: undefined, turnEnd: 9 }),
      ],
      host(),
    )
    expect(raised.map((r) => r.closed)).toEqual([true, false])

    // rising again later announces fresh, never before
    b.publish([item({ sessionId: 's1' })], host())
    expect(raised).toHaveLength(3)
    expect(raised[2].closed).toBe(false)
  })

  it('stays silent while visible, ungranted, or without needs-input rows', () => {
    const b = bridge()
    const items = [item({ sessionId: 's1' }), item({ sessionId: 's3', kind: 'needs-review' })]

    hidden = false
    b.publish(items, host())
    expect(raised).toHaveLength(0)

    hidden = true
    b.publish(items, host()) // needs-review is not desktop-notification material
    expect(raised).toHaveLength(1)

    b.dismissAll()
    expect(raised[0].closed).toBe(true)
    b.publish([item({ sessionId: 's1' })], host()) // dismissed items may remind later
    expect(raised).toHaveLength(2)
  })

  it('wires tag and click-through through the platform notification', () => {
    const b = createNotificationBridge({ hidden: () => true })

    b.publish([item({ sessionId: 's1' })], host())

    expect(instances).toHaveLength(1)
    expect(instances[0].title).toBe('s1 needs input')
    expect(instances[0].options).toEqual({ body: 'allow write?', tag: 's1:1' })

    instances[0].onclick?.(new Event('click'))
    expect(opened).toEqual(['s1'])
    expect(instances[0].closed).toBe(true) // click-through consumes the toast
  })

  it('keeps twin instances in distinct notification identities', () => {
    const b = bridge()
    // twins share a session id and dialog id, told apart by pid
    const twins = [
      item({ sessionId: 's1', pid: 100 }),
      item({ sessionId: 's1', pid: 200, reason: 'other prompt' }),
    ]

    b.publish(twins, host())
    expect(raised).toHaveLength(2) // the second twin is never suppressed
    expect(raised[0].req.tag).toBe('s1:100')
    expect(raised[1].req.tag).toBe('s1:200')

    b.publish(twins, host()) // both stay announced, neither re-raises
    expect(raised).toHaveLength(2)
  })

  it('settles one twin without closing the other twin', () => {
    const b = bridge()
    const twins = [
      item({ sessionId: 's1', pid: 100 }),
      item({ sessionId: 's1', pid: 200, reason: 'other prompt' }),
    ]
    b.publish(twins, host())

    // the first twin settles: only its notification closes
    b.publish([twins[1]], host())
    expect(raised.map((r) => r.closed)).toEqual([true, false])

    // the settled twin rises again fresh while the survivor stays quiet
    b.publish(twins, host())
    expect(raised).toHaveLength(3)
    expect(raised[2].closed).toBe(false)

    // the survivor settles too: its own notification closes at last
    b.publish([], host())
    expect(raised.map((r) => r.closed)).toEqual([true, true, true])
  })
})

describe('raiseOnce', () => {
  beforeEach(() => {
    hidden = true
    raised = []
    opened = []
    names = {}
    instances = []
    vi.stubGlobal('Notification', StubNotification)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function onceBridge() {
    return createNotificationBridge({
      hidden: () => hidden,
      notify: (req) => {
        const entry: Raised = { req, closed: false }
        raised.push(entry)
        return {
          close() {
            entry.closed = true
          },
        }
      },
    })
  }

  it('announces one keyed notice exactly once', () => {
    const b = onceBridge()
    names = { child: 'Deploy' }

    b.raiseOnce('chain:chn_1', {
      title: 'Chain into Deploy failed',
      body: 'reason',
      tag: 'chain-chn_1',
      onclick: () => {},
    })
    b.raiseOnce('chain:chn_1', { title: 'again', body: '', tag: '', onclick: () => {} })
    expect(raised).toHaveLength(1)
    expect(raised[0].req.title).toBe('Chain into Deploy failed')

    // a different key is its own notice
    b.raiseOnce('chain:chn_2', { title: 'other', body: '', tag: '', onclick: () => {} })
    expect(raised).toHaveLength(2)
  })

  it('stays quiet while visible and dismisses with everything', () => {
    const b = onceBridge()

    hidden = false
    b.raiseOnce('k', { title: 'x', body: '', tag: '', onclick: () => {} })
    expect(raised).toHaveLength(0)

    hidden = true
    b.raiseOnce('k', { title: 'x', body: '', tag: '', onclick: () => {} })
    expect(raised).toHaveLength(1)

    b.dismissAll()
    expect(raised[0].closed).toBe(true)
    // the forgetful key may announce again after a dismiss-all
    b.raiseOnce('k', { title: 'x', body: '', tag: '', onclick: () => {} })
    expect(raised).toHaveLength(2)
  })

  it('activating the notice runs its click-through', () => {
    const b = onceBridge()
    b.raiseOnce('chain:chn_1', {
      title: 'Chain into Deploy failed',
      body: 'reason',
      tag: 'chain-chn_1',
      onclick: () => opened.push('child'),
    })
    raised[0].req.onclick()
    expect(opened).toEqual(['child'])
  })
})
