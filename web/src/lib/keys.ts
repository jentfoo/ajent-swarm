// caretInInput reports whether a press belongs to a text field: the permit
// note, the composer, any dialog answer box. Shared with workspace keys.
export function caretInInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
}

// isChord reports whether a press carries a platform modifier: chords like
// Ctrl+X belong to the browser and OS, never to a keybinding.
export function isChord(ev: KeyboardEvent): boolean {
  return ev.ctrlKey || ev.metaKey || ev.altKey
}

// plainUnclaimed reports whether a keydown is a plain, unclaimed press: no
// earlier listener claimed it, no IME composition holds it, and it carries no
// platform chord unless the caller owns chord families itself. The shared
// core of every keybinding guard, surface gates layer on top of it.
export function plainUnclaimed(ev: KeyboardEvent, opts?: { allowChords?: boolean }): boolean {
  if (ev.defaultPrevented || ev.isComposing) return false
  return opts?.allowChords === true || !isChord(ev)
}
