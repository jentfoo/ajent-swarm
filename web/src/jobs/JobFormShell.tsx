import type { FormEvent, ReactNode } from 'react'
import type { ReactElement } from 'react'

import { ModalCancelButton, ModalShell } from '../ui/ModalShell'
import { FormActions } from '../ui/FormActions'

// JobFormShell is the one job-form chrome: the job-editor modal with its
// scroll body and action footer, the cancel and submit buttons included. The
// scroll body and action footer split the form so mobile keeps the buttons
// clear of the keyboard; the section files bound the two on phones.
export function JobFormShell({
  label,
  dirty,
  saving,
  onClose,
  beforeActions,
  submitLabel,
  submitDisabled,
  onSubmit,
  children,
}: {
  label: string
  dirty?: boolean
  saving: boolean
  onClose: () => void
  // the footer's leading slot, the editor's armed delete
  beforeActions?: ReactNode
  submitLabel: string
  submitDisabled: boolean
  onSubmit: (ev: FormEvent) => void
  children: ReactNode
}): ReactElement {
  return (
    <ModalShell label={label} className="job-editor" showClose dirty={dirty} onClose={onClose}>
      <form onSubmit={onSubmit}>
        <div className="editor-scroll">{children}</div>
        <FormActions
          leading={beforeActions}
          cancel={<ModalCancelButton disabled={saving} />}
          submitLabel={submitLabel}
          submitDisabled={submitDisabled}
        />
      </form>
    </ModalShell>
  )
}
