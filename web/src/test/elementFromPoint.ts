import { vi } from 'vitest'

// UnderAnswer is what the mocked elementFromPoint returns: a fixed element
// (or null), or a resolver of the probed point for drags whose finger moves
// between hit tests.
export type UnderAnswer = Element | null | ((x: number, y: number) => Element | null)

// jsdom has no layout, so document.elementFromPoint does not exist there.
// pointAt installs one answering `answer`, for drag gestures that resolve the
// row under a held pointer. `set` swaps the answer mid-test, `restore`
// undoes the install.
export function pointAt(answer: UnderAnswer) {
  const holder = document as { elementFromPoint?: typeof document.elementFromPoint }
  const original = holder.elementFromPoint
  let under = answer
  const spy = vi.fn((x: number, y: number) => (typeof under === 'function' ? under(x, y) : under))
  holder.elementFromPoint = spy
  return {
    set(next: UnderAnswer) {
      under = next
    },
    restore() {
      if (original === undefined) delete holder.elementFromPoint
      else holder.elementFromPoint = original
    },
  }
}
