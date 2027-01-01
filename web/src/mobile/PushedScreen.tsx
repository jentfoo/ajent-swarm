import { useRef } from 'react'
import type { ReactElement, ReactNode } from 'react'

import { ModalShell } from '../ui/ModalShell'
import { useDiscardGuard } from '../ui/useDiscardGuard'
import { HistoryShield } from '../ui/useOverlayBack'
import { useOverlayLayer } from '../ui/useOverlayLayer'

// PushedScreen is the shared chrome for the full-screen panels that read as
// layers on phones (tools, agent settings): a fixed panel titled by `title`, a
// Back header above the scrollable children. Escape closes through the shared
// overlay stack, opening pushes a history entry so the platform back gesture
// closes the layer instead of leaving the session. The panel rides the same
// focus contract as ModalShell and BottomSheet: opening takes focus into the
// panel, Tab cycles inside it, and closing restores focus to what opened it.
// Passing `dirty` opts the layer into the discard guard forms need: platform
// back, ← Back and Escape confirm before dropping typed content, the same
// contract ModalShell keeps. Callers mount it only while open.
export function PushedScreen({
  title,
  dirty,
  onClose,
  children,
}: {
  title: string
  // any value mounts the back guard; true makes close requests ask first
  dirty?: boolean
  onClose: () => void
  children: ReactNode
}): ReactElement {
  const panelRef = useRef<HTMLElement>(null)

  const { requestClose, confirming, keepEditing, discard, historyShield } = useDiscardGuard(
    onClose,
    dirty,
    { alwaysBack: true },
  )

  // the guard's history shield owns the history entry, so `back` stays off here
  useOverlayLayer(panelRef, requestClose, { back: false })

  return (
    <section
      className="pushed-screen"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      tabIndex={-1}
      ref={panelRef}
    >
      <header className="pushed-header">
        <button type="button" onClick={requestClose}>
          ← Back
        </button>
        <h2>{title}</h2>
      </header>
      {children}
      {historyShield}
      {confirming && (
        <>
          {/* a second back while asking cancels the question, never the layer */}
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
    </section>
  )
}
