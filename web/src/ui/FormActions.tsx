import type { ReactElement, ReactNode } from 'react'

// FormActions is the one editor footer: the leading slot, a spacer pushing the
// actions right, the shell's cancel affordance and the submit. Every modal and
// pushed editor ends in it, so the action row stays in step everywhere.
export function FormActions({
  leading,
  cancel,
  submitLabel,
  submitDisabled,
}: {
  leading?: ReactNode
  cancel?: ReactNode
  submitLabel: string
  submitDisabled: boolean
}): ReactElement {
  return (
    <div className="editor-actions">
      {leading}
      <span className="spacer" style={{ flex: 1 }} />
      {cancel}
      <button className="primary" type="submit" disabled={submitDisabled}>
        {submitLabel}
      </button>
    </div>
  )
}
