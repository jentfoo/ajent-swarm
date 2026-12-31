import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { caretRow, rowInLine } from './visualRows'

// wrap builds tops for a line that wraps every per characters: rows sit 24px
// apart, the last row holds the tail.
function wrap(length: number, per: number): number[] {
  return Array.from({ length }, (_, i) => Math.floor(i / per) * 24)
}

describe('rowInLine', () => {
  it('fits_on_one_row', () => {
    const tops = wrap(6, 24)
    expect(rowInLine(tops, 0, 24)).toEqual({ row: 0, count: 1 })
    expect(rowInLine(tops, 5, 24)).toEqual({ row: 0, count: 1 })
  })

  it('pitch_jump_starts_row', () => {
    const tops = wrap(12, 6)
    expect(rowInLine(tops, 5, 24)).toEqual({ row: 0, count: 2 })
    expect(rowInLine(tops, 6, 24)).toEqual({ row: 1, count: 2 })
    expect(rowInLine(tops, 12, 24)).toEqual({ row: 1, count: 2 })
  })

  it('counts_every_wrapped_row', () => {
    const tops = wrap(18, 6)
    expect(rowInLine(tops, 11, 24)).toEqual({ row: 1, count: 3 })
    expect(rowInLine(tops, 18, 24)).toEqual({ row: 2, count: 3 })
  })

  it('mixed_fonts_stay_one_row', () => {
    // fallback fonts shift a box within its row, never by half a pitch
    const tops = [0, 3, 1, 2, 24, 27, 25]
    expect(rowInLine(tops, 3, 24)).toEqual({ row: 0, count: 2 })
    expect(rowInLine(tops, 4, 24)).toEqual({ row: 1, count: 2 })
  })

  it('skips_boxless_characters', () => {
    // a leading joiner paints nowhere: it must not open a phantom row at 0
    const tops = [Number.NaN, 30, 31, 54, 55]
    expect(rowInLine(tops, 0, 24)).toEqual({ row: 0, count: 2 })
    expect(rowInLine(tops, 2, 24)).toEqual({ row: 0, count: 2 })
    expect(rowInLine(tops, 3, 24)).toEqual({ row: 1, count: 2 })
    expect(rowInLine([Number.NaN, Number.NaN], 1, 24)).toEqual({ row: 0, count: 1 })
  })

  it('one_row_without_pitch', () => {
    expect(rowInLine(wrap(6, 3), 2, 0)).toEqual({ row: 0, count: 1 })
    expect(rowInLine(wrap(6, 3), 2, Number.NaN)).toEqual({ row: 0, count: 1 })
    expect(rowInLine([], 0, 24)).toEqual({ row: 0, count: 1 })
  })
})

// rowSplit drives the fake Range rectangles: mirrored characters before it
// paint on row 0, the rest 24px lower on row 1.
let rowSplit = 6

beforeEach(() => {
  // jsdom ships no Range rectangles; a two-row fake keeps the mirror walk
  // observable
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    writable: true,
    value: function (this: Range) {
      const top = this.startOffset < rowSplit ? 0 : 24
      return [new DOMRect(0, top, 8, 16)] as unknown as DOMRectList
    },
  })
})

afterEach(() => {
  delete (Range.prototype as unknown as { getClientRects?: unknown }).getClientRects
  vi.restoreAllMocks()
})

// stubLineHeight pins the computed line box the pitch reads, since jsdom
// reports 'normal'.
function stubLineHeight() {
  const real = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const style = real(el, pseudo)
    return new Proxy(style, {
      get(target, prop) {
        if (prop === 'lineHeight') return '24px'
        const value = Reflect.get(target, prop, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  })
}

describe('caretRow', () => {
  it('degrades_without_a_box', () => {
    // jsdom lays nothing out: a field off the document reports no content box
    const area = document.createElement('textarea')
    area.value = 'a draft that would wrap'
    expect(caretRow(area, 8)).toEqual({ row: 0, count: 1 })
  })

  it('measures_the_caret_line', () => {
    const area = document.createElement('textarea')
    document.body.appendChild(area)
    Object.defineProperty(area, 'clientWidth', { configurable: true, value: 400 })
    stubLineHeight()

    rowSplit = 6
    area.value = 'aaaa bbbbb ccc'
    expect(caretRow(area, 3)).toEqual({ row: 0, count: 2 })
    expect(caretRow(area, 7)).toEqual({ row: 1, count: 2 })

    // a narrower wrap moves the boundary: the walk follows the rectangles
    rowSplit = 12
    expect(caretRow(area, 11)).toEqual({ row: 0, count: 2 })
    expect(caretRow(area, 13)).toEqual({ row: 1, count: 2 })

    // only the caret's logical line is mirrored, so the offsets renumber
    // against the slice
    rowSplit = 6
    area.value = 'x\naaaa bbbbb ccc\ny'
    expect(caretRow(area, 3)).toEqual({ row: 0, count: 2 })
    expect(caretRow(area, 11)).toEqual({ row: 1, count: 2 })
  })

  it('ignores_a_boxless_leading_character', () => {
    const area = document.createElement('textarea')
    document.body.appendChild(area)
    Object.defineProperty(area, 'clientWidth', { configurable: true, value: 400 })
    stubLineHeight()
    // the first character paints no box, the rest two rows 40 and 64 down
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      writable: true,
      value: function (this: Range) {
        if (this.startOffset === 0) return []
        const top = this.startOffset < 6 ? 40 : 64
        return [new DOMRect(0, top, 8, 16)] as unknown as DOMRectList
      },
    })
    area.value = 'aaaa bbbbb ccc'
    expect(caretRow(area, 3)).toEqual({ row: 0, count: 2 })
    expect(caretRow(area, 7)).toEqual({ row: 1, count: 2 })
  })
})
