import { ChainFields, chainSubmitLabel } from './ChainFields'
import { ModalCancelButton, ModalShell } from '../ui/ModalShell'
import type { ChainForm } from './useChainForm'

// ChainDialog is the desktop shell of the shared chain form: the modal chrome
// around ChainFields. The form state rides in from the draft surface, so a
// breakpoint swap or session remount never drops typed prompts.
export function ChainDialog({ form, onClose }: { form: ChainForm; onClose: () => void }) {
  return (
    <ModalShell
      label={`Chain ${form.childName} after ${form.parentName}`}
      className="chain-dialog"
      showClose
      dirty={form.dirty || undefined}
      onClose={() => {
        if (!form.saving) onClose()
      }}
    >
      <ChainFields
        form={form}
        footer={
          <div className="editor-actions">
            <span className="spacer" style={{ flex: 1 }} />
            <ModalCancelButton disabled={form.saving} />
            <button className="primary" type="submit" disabled={form.saving}>
              {chainSubmitLabel(form.editing, form.saving)}
            </button>
          </div>
        }
      />
    </ModalShell>
  )
}
