import type { RefObject } from 'react'

import { useOverlayDismiss } from './overlayStack'
import { useFocusTrap } from './useFocusTrap'
import { useOverlayBack } from './useOverlayBack'

interface OverlayLayerOptions {
  trap?: boolean // default true: Tab containment and focus recapture
  back?: boolean // default true: a history entry closing the layer on back
}

// useOverlayLayer is the one place the shared layer contract's order lives:
// useOverlayDismiss owns stack order, Escape and the focus restore on close,
// useFocusTrap owns Tab containment and focus recapture while this layer is
// the topmost, and useOverlayBack ties it to browser history. Both flags are
// read on each render, callers pass literals.
export function useOverlayLayer<T extends HTMLElement>(
  ref: RefObject<T | null>,
  onClose: () => void,
  opts?: OverlayLayerOptions,
): void {
  useOverlayDismiss(ref, onClose)
  useFocusTrap(ref, opts?.trap !== false)
  useOverlayBack(onClose, opts?.back !== false)
}
