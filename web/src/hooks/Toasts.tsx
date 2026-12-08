import { useState } from 'react'
import type { ReactElement } from 'react'

import { CloseIcon } from '../ui/icons'
import type { ToastView } from './useToasts'

interface ToastHandlers {
  onDismiss: (id: number) => void
  onPause: (id: number) => void
  onResume: (id: number) => void
}

// ToastRow is one toast's text, optional action and named close control. The
// action disables itself while its promise runs, so a double tap cannot issue
// the same undo twice.
function ToastRow({
  toast: t,
  onDismiss,
  onPause,
  onResume,
}: ToastHandlers & { toast: ToastView }) {
  const [busy, setBusy] = useState(false)
  const runAction = async () => {
    if (busy || t.action === undefined) return
    setBusy(true)
    try {
      await t.action.onClick(t.id)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className={`toast ${t.level}`}
      role={t.level === 'error' ? 'alert' : 'status'}
      aria-atomic="true"
      // a finger tapping through must not park the row, only a resting mouse
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') onPause(t.id)
      }}
      onPointerLeave={(e) => {
        // the focused controls keep their hold after the pointer leaves
        if (e.pointerType === 'mouse' && !e.currentTarget.contains(document.activeElement)) {
          onResume(t.id)
        }
      }}
    >
      <span className="toast-text">{t.text}</span>
      {t.action !== undefined && (
        <button
          type="button"
          className="toast-action"
          disabled={busy}
          onClick={() => void runAction()}
          onFocus={() => onPause(t.id)}
          onBlur={() => onResume(t.id)}
        >
          {t.action.label}
        </button>
      )}
      <button
        type="button"
        className="icon-btn toast-close"
        aria-label="Dismiss notification"
        onClick={() => onDismiss(t.id)}
        onFocus={() => onPause(t.id)}
        onBlur={() => onResume(t.id)}
      >
        <CloseIcon size={14} />
      </button>
    </div>
  )
}

// Toasts is the shared toast stack both session chromes mount as their last
// child: rows in arrival order with level classes, each its own live region so
// info reads politely and an error asserts. The wrapper is layout only, so an
// arriving row never re-announces the stack, and it stays mounted while empty
// to keep the container's identity stable.
export function Toasts({
  toasts,
  ...handlers
}: ToastHandlers & { toasts: ToastView[] }): ReactElement {
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <ToastRow key={t.id} toast={t} {...handlers} />
      ))}
    </div>
  )
}

// LaunchToasts is the top-right stack for automatic grouping, one row below
// the surface stack, so it stays clear of the composer and the action rides
// the row's right edge where an undo belongs.
export function LaunchToasts({
  toasts,
  ...handlers
}: ToastHandlers & { toasts: ToastView[] }): ReactElement {
  return (
    <div className="launch-toasts">
      {toasts.map((t) => (
        <ToastRow key={t.id} toast={t} {...handlers} />
      ))}
    </div>
  )
}
