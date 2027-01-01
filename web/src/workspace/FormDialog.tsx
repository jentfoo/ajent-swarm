import type { ReactElement, ReactNode } from 'react'

import { ModalShell } from '../ui/ModalShell'

// FormDialog is the desktop modal shell of the shared chain and follow-up
// forms: the modal chrome around the fields, standing down its close while a
// submit is in flight. The form state rides in from the draft surface, so a
// breakpoint swap or session remount never drops typed prompts.
export function FormDialog({
  label,
  className,
  dirty,
  saving,
  onClose,
  children,
}: {
  label: string
  className?: string
  dirty?: boolean
  saving: boolean
  onClose: () => void
  children: ReactNode
}): ReactElement {
  return (
    <ModalShell
      label={label}
      className={className}
      showClose
      dirty={dirty || undefined}
      onClose={() => {
        if (!saving) onClose()
      }}
    >
      {children}
    </ModalShell>
  )
}
