import { plainUnclaimed } from '../lib/keys'
import { overlayOpen } from './overlayStack'

// pressIsUnclaimed reports whether a plain keydown is up for grabs: no earlier
// listener claimed it, no IME composition holds it, and it carries no platform
// chord. `overlays` stands the press down behind an open layer, leaving keys
// to what the layer shows. `allowChords` serves the few bindings that own
// chord families themselves (workspace mod/alt moves). The shared first gate
// of every content keybinding.
export function pressIsUnclaimed(
  ev: KeyboardEvent,
  opts?: { overlays?: boolean; allowChords?: boolean },
): boolean {
  if (!plainUnclaimed(ev, { allowChords: opts?.allowChords })) return false
  return !opts?.overlays || !overlayOpen()
}
