import { describe, expect, it } from 'vitest'

import { caretInInput, isChord, plainUnclaimed } from './keys'

describe('caretInInput', () => {
  it('sees text fields', () => {
    const input = document.createElement('input')
    const area = document.createElement('textarea')
    const select = document.createElement('select')
    expect(caretInInput(input)).toBe(true)
    expect(caretInInput(area)).toBe(true)
    expect(caretInInput(select)).toBe(true)
  })

  it('sees everything else as free', () => {
    expect(caretInInput(document.createElement('div'))).toBe(false)
    expect(caretInInput(document.body)).toBe(false)
    expect(caretInInput(null)).toBe(false)
  })
})

describe('isChord', () => {
  it('sees every platform modifier', () => {
    expect(isChord({ ctrlKey: true } as KeyboardEvent)).toBe(true)
    expect(isChord({ metaKey: true } as KeyboardEvent)).toBe(true)
    expect(isChord({ altKey: true } as KeyboardEvent)).toBe(true)
    expect(isChord({ ctrlKey: false, metaKey: false, altKey: false } as KeyboardEvent)).toBe(false)
  })
})

describe('plainUnclaimed', () => {
  it('accepts a plain uncomposed press', () => {
    expect(plainUnclaimed({ defaultPrevented: false, isComposing: false } as KeyboardEvent)).toBe(
      true,
    )
  })

  it('refuses claimed, composing and chorded presses', () => {
    expect(plainUnclaimed({ defaultPrevented: true } as KeyboardEvent)).toBe(false)
    expect(plainUnclaimed({ isComposing: true } as KeyboardEvent)).toBe(false)
    expect(plainUnclaimed({ metaKey: true } as KeyboardEvent)).toBe(false)
  })

  it('allowChords admits platform modifiers', () => {
    expect(
      plainUnclaimed(
        { defaultPrevented: false, isComposing: false, metaKey: true } as KeyboardEvent,
        {
          allowChords: true,
        },
      ),
    ).toBe(true)
    // a claimed press stays claimed whatever the chord answer
    expect(
      plainUnclaimed({ defaultPrevented: true, metaKey: true } as KeyboardEvent, {
        allowChords: true,
      }),
    ).toBe(false)
    expect(
      plainUnclaimed({ isComposing: true, metaKey: true } as KeyboardEvent, { allowChords: true }),
    ).toBe(false)
  })
})
