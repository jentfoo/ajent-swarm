import { describe, expect, it } from 'vitest'

import { oneLine, splitRows, trimZero } from './text'

describe('splitRows', () => {
  it('splits on newlines', () => {
    expect(splitRows('a\nb\nc')).toEqual(['a', 'b', 'c'])
  })

  it('ends the final row on a trailing newline', () => {
    expect(splitRows('a\nb\n')).toEqual(['a', 'b'])
  })

  it('keeps a lone value intact', () => {
    expect(splitRows('solo')).toEqual(['solo'])
  })
})

describe('trimZero', () => {
  it('drops a trailing .0', () => {
    expect(trimZero('200.0')).toBe('200')
  })

  it('keeps other fractions', () => {
    expect(trimZero('200.5')).toBe('200.5')
    expect(trimZero('200')).toBe('200')
  })
})

describe('oneLine', () => {
  it('takes the first line trimmed', () => {
    expect(oneLine('  first\nsecond')).toBe('first')
  })

  it('caps long values with an ellipsis', () => {
    const long = 'x'.repeat(100)
    expect(oneLine(long)).toHaveLength(80)
    expect(oneLine(long).endsWith('…')).toBe(true)
  })
})
