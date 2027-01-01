import { describe, expect, it } from 'vitest'

import { readStored, readStoredText, writeStored, writeStoredText } from './storage'

describe('readStored', () => {
  it('parses a stored value', () => {
    localStorage.setItem('k', JSON.stringify({ n: 3 }))
    expect(readStored('k', (raw) => raw as { n: number }, { n: 0 })).toEqual({ n: 3 })
  })

  it('falls back when the key is missing', () => {
    expect(readStored('missing', (raw) => raw as string, 'fb')).toBe('fb')
  })

  it('falls back when the parser rejects the value', () => {
    localStorage.setItem('bad', JSON.stringify(42))
    expect(
      readStored(
        'bad',
        (raw) => {
          if (typeof raw !== 'string') throw new Error('not a string')
          return raw
        },
        'fb',
      ),
    ).toBe('fb')
  })

  it('falls back on corrupt JSON', () => {
    localStorage.setItem('corrupt', '{nope')
    expect(readStored('corrupt', (raw) => raw as string, 'fb')).toBe('fb')
  })
})

describe('writeStored', () => {
  it('persists JSON', () => {
    writeStored('w', { a: 1 })
    expect(localStorage.getItem('w')).toBe('{"a":1}')
  })
})

describe('readStoredText', () => {
  it('reads a raw value', () => {
    localStorage.setItem('t', 'dark')
    expect(readStoredText('t')).toBe('dark')
  })

  it('returns null when the key is missing', () => {
    expect(readStoredText('missing')).toBeNull()
  })
})

describe('writeStoredText', () => {
  it('persists without JSON encoding', () => {
    writeStoredText('w', 'light')
    expect(localStorage.getItem('w')).toBe('light')
  })
})
