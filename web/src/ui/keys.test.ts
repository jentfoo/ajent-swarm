import { describe, expect, it } from 'vitest'

import { pressIsUnclaimed } from './keys'
import { overlayEnter, overlayLeave } from './overlayStack'

// pressIsUnclaimed layers the overlay gate over lib/keys' plainUnclaimed,
// whose branches lib/keys.test.ts owns, so only the gate is tested here.

function press(init: Partial<KeyboardEventInit> = {}): KeyboardEvent {
  return new KeyboardEvent('keydown', { key: 'k', cancelable: true, ...init })
}

describe('pressIsUnclaimed', () => {
  it('keeps shift presses, they carry keys like ?', () => {
    expect(pressIsUnclaimed(press({ shiftKey: true }))).toBe(true)
  })

  it('stands down behind an open overlay only when asked', () => {
    const layer = document.createElement('div')
    overlayEnter(layer)
    try {
      expect(pressIsUnclaimed(press(), { overlays: true })).toBe(false)
      // without the opt-out the press stays up for grabs
      expect(pressIsUnclaimed(press())).toBe(true)
    } finally {
      overlayLeave(layer)
    }
    expect(pressIsUnclaimed(press(), { overlays: true })).toBe(true)
  })
})
