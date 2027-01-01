import { render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'

import { ToastProvider } from '../ui/toastContext'

import { useSessionEscape } from './useSessionEscape'
import { overlayEnter, overlayLeave } from '../ui/overlayStack'

// The partition is the contract: a working turn interrupts on Escape, the
// idle pair opens the rewind picker, and a not-idle press belongs to neither.
// Each case mounts one config and dispatches keys at window, the way the
// bound listener sees them.

function Harness(props: {
  working?: boolean
  oneshot?: boolean
  phase?: 'live' | 'connecting'
  dialogs?: number
  enabled?: boolean
  onRewind?: () => void
}): ReactElement | null {
  useSessionEscape({
    sessionId: '01S',
    working: props.working ?? false,
    oneshot: props.oneshot ?? false,
    phase: props.phase ?? 'live',
    dialogs: props.dialogs ?? 0,
    enabled: props.enabled,
    onRewind: props.onRewind,
  })
  return null
}

interface MountOptions {
  working?: boolean
  oneshot?: boolean
  phase?: 'live' | 'connecting'
  dialogs?: number
  enabled?: boolean
  onRewind?: () => void
}

function mount(opts: MountOptions) {
  const onRewind = opts.onRewind ?? vi.fn()
  // the interrupt's guarded fire is owned by useInterruptStream; the partition
  // only decides whether the binding exists, so the escape path is observed
  // through what the rewind half leaves armed
  const view = render(
    <ToastProvider push={() => 0}>
      <Harness {...opts} onRewind={'onRewind' in opts ? opts.onRewind : onRewind} />
    </ToastProvider>,
  )
  return { onRewind, view }
}

function escape(): boolean {
  const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  window.dispatchEvent(ev)
  return ev.defaultPrevented
}

describe('useSessionEscape', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('fires the rewind picker on the idle pair', () => {
    const { onRewind } = mount({})
    expect(escape()).toBe(false) // the first press keeps other meanings
    expect(escape()).toBe(true) // the second press is the gesture's own
    expect(onRewind).toHaveBeenCalledOnce()
  })

  it('the working press owns Escape and disarms the pair', () => {
    const { onRewind } = mount({ working: true })
    expect(escape()).toBe(true) // the interrupt claims the working press
    expect(escape()).toBe(false) // disarmed: a lone press, not a pair
    expect(onRewind).not.toHaveBeenCalled()
  })

  it('a dialog or a dead phase keeps the pair disarmed', () => {
    const { onRewind } = mount({ dialogs: 1 })
    escape()
    escape()
    expect(onRewind).not.toHaveBeenCalled()

    const other = mount({ phase: 'connecting' })
    escape()
    escape()
    expect(other.onRewind).not.toHaveBeenCalled()
  })

  it('an overlay press disarms instead of arming', () => {
    const { onRewind } = mount({})
    escape() // arms
    const layer = document.createElement('div')
    document.body.appendChild(layer)
    overlayEnter(layer)
    escape() // belongs to the overlay, never arms
    overlayLeave(layer)
    layer.remove()

    expect(escape()).toBe(false)
    expect(onRewind).not.toHaveBeenCalled()
  })

  it('leaves the pair unclaimed without an onRewind', () => {
    // mobile without hardware rewind: the presses claim nothing, so the
    // surface's own Escape handling keeps working
    mount({ onRewind: undefined })
    expect(escape()).toBe(false)
    expect(escape()).toBe(false)
  })

  it('stands down entirely when disabled', () => {
    const { onRewind } = mount({ enabled: false })
    escape()
    escape()
    expect(onRewind).not.toHaveBeenCalled()
  })

  it('a one-shot stands the interrupt down', () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    mount({ working: true, oneshot: true })

    // the binding never exists, so the press stays unclaimed and no
    // interrupt request goes out
    expect(escape()).toBe(false)
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/interrupt'))).toHaveLength(
      0,
    )
  })
})
