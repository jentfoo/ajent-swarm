import { describe, expect, it, vi } from 'vitest'

import { installLaunchToastDrain, notifyLaunchToast } from './launchToasts'
import type { LaunchToastRequest } from './launchToasts'

describe('notifyLaunchToast', () => {
  it('queues requests raised before a drain installs', () => {
    const run = vi.fn()
    notifyLaunchToast({ text: 'first' })
    notifyLaunchToast({ text: 'second', action: { label: 'View', run } })
    const seen: LaunchToastRequest[] = []
    const uninstall = installLaunchToastDrain((req) => seen.push(req))
    expect(seen.map((req) => req.text)).toEqual(['first', 'second'])
    // the action rides with its request
    expect(seen[1]!.action).toEqual({ label: 'View', run })
    uninstall()
  })

  it('hands later requests straight to the drain', () => {
    const seen: string[] = []
    const uninstall = installLaunchToastDrain((req) => seen.push(req.text))
    notifyLaunchToast({ text: 'live' })
    expect(seen).toEqual(['live'])
    uninstall()
  })

  it('detaches on uninstall and queues again', () => {
    const seen: string[] = []
    const uninstall = installLaunchToastDrain((req) => seen.push(req.text))
    uninstall()
    notifyLaunchToast({ text: 'after' })
    expect(seen).toEqual([])
    const seen2: string[] = []
    const uninstall2 = installLaunchToastDrain((req) => seen2.push(req.text))
    expect(seen2).toEqual(['after'])
    uninstall2()
  })
})
