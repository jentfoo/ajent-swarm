// Visual rows for the prompt textarea: the rows the browser actually wraps the
// field's text into, so arrow navigation (PromptEditor) treats a wrapped row
// as a row instead of a newline offset. Anything that cannot be measured
// degrades to the newline-based view.

// CaretRow names where a caret sits among the visual rows its logical line
// paints: row is the zero-based row holding the caret, count the rows the
// line wraps to.
export interface CaretRow {
  row: number
  count: number
}

// maxMeasure bounds one measurement's character walk, so a pathological
// one-line draft costs a bounded read per press instead of an unbounded one.
const maxMeasure = 20_000

// layoutStyles carries every computed property that decides where text wraps:
// the mirror must break lines exactly where the field does, so any
// wrap-affecting style the field's CSS gains has to join this list.
const layoutStyles = [
  '-webkit-text-size-adjust',
  'direction',
  'font-family',
  'font-feature-settings',
  'font-kerning',
  'font-language-override',
  'font-optical-sizing',
  'font-palette',
  'font-size',
  'font-size-adjust',
  'font-stretch',
  'font-style',
  'font-synthesis',
  'font-variant-caps',
  'font-variant-east-asian',
  'font-variant-ligatures',
  'font-variant-numeric',
  'font-variant-position',
  'font-variation-settings',
  'font-weight',
  'hyphens',
  'letter-spacing',
  'line-break',
  'line-height',
  'overflow-wrap',
  'tab-size',
  'text-orientation',
  'text-rendering',
  'text-size-adjust',
  'text-transform',
  'text-wrap',
  'unicode-bidi',
  'white-space',
  'word-break',
  'word-spacing',
  'writing-mode',
]

// caretRow reports where the field's caret paints among the visual rows its
// logical line wraps to, measured in a hidden mirror of the field's own text
// layout. A field that cannot be measured (no box yet, no layout engine)
// reads as one row, the newline-based view.
export function caretRow(area: HTMLTextAreaElement, caret: number): CaretRow {
  const view = area.ownerDocument.defaultView
  const style = view?.getComputedStyle(area)
  const pitch = style === undefined ? 0 : Number.parseFloat(style.lineHeight)
  if (style === undefined || !(pitch > 0)) return { row: 0, count: 1 }
  const value = area.value
  const lineStart = value.slice(0, caret).lastIndexOf('\n') + 1
  const newline = value.indexOf('\n', caret)
  const lineEnd = newline === -1 ? value.length : newline
  const tops = lineTops(area, style, value.slice(lineStart, lineEnd))
  if (tops === undefined) return { row: 0, count: 1 }
  return rowInLine(tops, caret - lineStart, pitch)
}

// rowInLine locates the caret among the visual rows one logical line paints:
// tops holds one vertical position per character in paint order, NaN for one
// that paints nowhere and rides the row before it, pitch the row height the
// renderer spaces rows with. A character within half a pitch of a row's
// highest box shares that row, so mixed-font fallback inside one row never
// reads as a break. No tops or no pitch reads as a single row.
export function rowInLine(tops: readonly number[], caret: number, pitch: number): CaretRow {
  if (tops.length === 0 || !(pitch > 0)) return { row: 0, count: 1 }
  let row = 0
  let count = 1
  let bandTop = Number.NaN
  for (let i = 0; i < tops.length; i++) {
    const top = tops[i]
    if (Number.isNaN(top)) continue
    if (Number.isNaN(bandTop)) {
      bandTop = top
    } else if (top - bandTop >= pitch / 2) {
      count++
      if (i <= caret) row++
      bandTop = top
    } else if (top < bandTop) {
      bandTop = top
    }
  }
  return { row, count }
}

// lineTops paints lineText in a hidden mirror of the field's text layout and
// returns one vertical position per character, NaN where a character paints
// nowhere, undefined when there is nothing to measure against (no body, no
// content box).
function lineTops(
  area: HTMLTextAreaElement,
  style: CSSStyleDeclaration,
  lineText: string,
): number[] | undefined {
  const doc = area.ownerDocument
  const body = doc.body
  if (body === null || lineText === '' || lineText.length > maxMeasure) {
    return undefined
  }
  // the mirror wraps inside the field's content box, the same width the
  // field's own text wraps in; clientWidth already leaves out borders and a
  // classic scrollbar
  const width =
    area.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight)
  if (!(width > 0)) return undefined
  const mirror = doc.createElement('div')
  mirror.appendChild(doc.createTextNode(lineText))
  const layout = mirror.style
  for (const prop of layoutStyles) layout.setProperty(prop, style.getPropertyValue(prop))
  // the box overrides pin the mirror to that content width alone, its rows
  // unclipped so every one of them reports a rectangle
  layout.setProperty('position', 'fixed')
  layout.setProperty('visibility', 'hidden')
  layout.setProperty('box-sizing', 'content-box')
  layout.setProperty('width', `${width}px`)
  layout.setProperty('margin', '0')
  layout.setProperty('padding', '0')
  layout.setProperty('border', '0')
  layout.setProperty('overflow', 'visible')
  const tops: number[] = new Array(lineText.length)
  try {
    body.appendChild(mirror)
    const node = mirror.firstChild as Text
    const range = doc.createRange()
    for (let i = 0; i < lineText.length; i++) {
      range.setStart(node, i)
      range.setEnd(node, i + 1)
      const rects = range.getClientRects()
      tops[i] = rects.length > 0 ? rects[0].top : Number.NaN
    }
    return tops
  } catch {
    return undefined
  } finally {
    mirror.remove()
  }
}
