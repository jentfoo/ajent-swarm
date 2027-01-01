import { createContext, useContext, useEffect, useRef } from 'react'
import type { ReactElement, ReactNode, RefObject } from 'react'

import { useLatest } from '../hooks/primitives/useLatest'
import { pressIsUnclaimed } from './keys'
import { overlayTopmost } from './overlayStack'
import { CloseIcon } from './icons'
import { useDiscardGuard } from './useDiscardGuard'
import { useOverlayLayer } from './useOverlayLayer'
import { HistoryShield } from './useOverlayBack'

// RequestCloseContext carries a shell's guarded close to its content: an
// in-form dismiss button rides the same discard confirm as Escape and ×.
const RequestCloseContext = createContext<(() => void) | null>(null)

// ModalShell is the one dialog chrome every centered modal shares: children
// render in a `card modal` over a fixed backdrop. A backdrop click or plain
// Escape calls `onClose`, Tab cycles inside, focus that escapes is pulled back
// while open, and closing returns focus to the element focused before opening.
// `label` names the dialog for assistive technology, `className` adds classes
// beside `card modal` so per-dialog widths still apply (e.g. rename-modal).
// `showClose` adds a visible × in the card's corner beside the Esc convention.
// `onKey`, when set, receives every other plain keydown while this shell is
// the topmost layer and the press is unclaimed, so dialog content can bind
// its own keys under the same stack discipline (the shortcut overlay's ?
// rides it).
// Passing `dirty` opts the dialog into the discard guard for forms that hold
// unsaved input: Escape, the backdrop, the × and browser back confirm before
// closing while dirty holds. It also mounts a history entry for the dialog's
// lifetime, so platform back reaches that same guard instead of unmounting the
// form behind it. Content Cancel buttons ride that guard through
// ModalCancelButton. `historyLayer` mounts that history entry for clean
// dialogs too, so platform back closes them. Omit both to close on every
// affordance directly.
// `cardRef` hands the card element to the caller, for content that must know
// its scroll owner (the run detail's recorded transcript).
export function ModalShell({
  label,
  className,
  showClose = false,
  onKey,
  dirty,
  historyLayer = false,
  cardRef,
  onClose,
  children,
}: {
  label: string
  className?: string
  showClose?: boolean
  onKey?: (ev: KeyboardEvent) => void
  // any value mounts the discard guard; true makes close requests ask first
  dirty?: boolean
  // mounts a history entry even without dirty, so platform back closes it
  historyLayer?: boolean
  cardRef?: RefObject<HTMLDivElement | null>
  onClose: () => void
  children: ReactNode
}): ReactElement {
  const localCardRef = useRef<HTMLDivElement>(null)
  const card = cardRef ?? localCardRef

  const { requestClose, confirming, keepEditing, discard, historyShield } = useDiscardGuard(
    onClose,
    dirty,
    { alwaysBack: historyLayer },
  )

  // latest onKey, so the window listener never resubscribes
  const keyRef = useLatest(onKey)

  // the shared layer contract: useOverlayDismiss owns stack order, Escape
  // and the focus restore on close, useFocusTrap owns Tab containment and
  // focus recapture while this shell is the topmost layer. The guard's
  // history shield owns the history entry, so `back` stays off here.
  useOverlayLayer(card, requestClose, { back: false })

  // onKey receives the plain keydowns neither the dismiss nor the trap
  // listener owns, only while this shell is the topmost layer
  useEffect(() => {
    const panel = card.current
    if (panel === null) return

    const onWindowKey = (ev: KeyboardEvent) => {
      // only the topmost layer answers, and never a press claimed elsewhere
      if (!overlayTopmost(panel) || !pressIsUnclaimed(ev)) return
      if (ev.key === 'Escape' || ev.key === 'Tab') return
      keyRef.current?.(ev)
    }

    window.addEventListener('keydown', onWindowKey)
    return () => window.removeEventListener('keydown', onWindowKey)
  }, [card, keyRef])

  return (
    <>
      {historyShield}
      <div className="modal-backdrop" role="presentation" onClick={requestClose}>
        <div
          ref={card}
          className={className === undefined ? 'card modal' : `card modal ${className}`}
          role="dialog"
          aria-modal="true"
          aria-label={label}
          tabIndex={-1}
          onClick={(ev) => ev.stopPropagation()}
        >
          {showClose && (
            <button
              type="button"
              className="modal-close icon-btn"
              aria-label="Close"
              onClick={requestClose}
            >
              <CloseIcon />
            </button>
          )}
          <RequestCloseContext.Provider value={requestClose}>
            {children}
          </RequestCloseContext.Provider>
        </div>
      </div>
      {confirming && (
        <>
          {/* a second back while asking cancels the question, never the dialog */}
          <HistoryShield onClose={keepEditing} />
          <ModalShell label="Discard changes?" className="discard-modal" onClose={keepEditing}>
            <h2 className="modal-title">Discard unsaved changes?</h2>
            <p className="muted">Edits to this form are not saved yet.</p>
            <div className="dialog-actions">
              <button type="button" onClick={keepEditing}>
                Keep editing
              </button>
              <button type="button" onClick={discard}>
                Discard
              </button>
            </div>
          </ModalShell>
        </>
      )}
    </>
  )
}

// ModalCancelButton is a form dialog's standard Cancel button: it rides its
// shell's guarded close, so dirty drafts ask before dropping exactly like the
// chrome does.
export function ModalCancelButton({ disabled = false }: { disabled?: boolean }): ReactElement {
  const requestClose = useContext(RequestCloseContext)
  if (requestClose === null) throw new Error('ModalCancelButton outside ModalShell')
  return (
    <button type="button" onClick={requestClose} disabled={disabled}>
      Cancel
    </button>
  )
}
