import { QueueFields, queueSubmitLabel } from './QueueFields'
import { ModalCancelButton, ModalShell } from '../ui/ModalShell'
import type { QueueFollowForm } from './useQueueFollowForm'

// QueueDialog is the desktop shell of the shared follow-up form: the modal
// chrome around QueueFields. The form state rides in from the draft surface,
// so a breakpoint swap or session remount never drops typed prompts.
export function QueueDialog({ form, onClose }: { form: QueueFollowForm; onClose: () => void }) {
  return (
    <ModalShell
      label={`Chain new session after ${form.parentName}`}
      className="chain-dialog"
      showClose
      dirty={form.dirty || undefined}
      onClose={() => {
        if (!form.saving) onClose()
      }}
    >
      <QueueFields
        form={form}
        footer={
          <div className="editor-actions">
            <span className="spacer" style={{ flex: 1 }} />
            <ModalCancelButton disabled={form.saving} />
            <button className="primary" type="submit" disabled={form.saving || form.pending}>
              {form.saving ? 'Chaining…' : queueSubmitLabel()}
            </button>
          </div>
        }
      />
    </ModalShell>
  )
}
