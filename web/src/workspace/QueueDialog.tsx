import { QueueFields } from './QueueFields'
import { FormDialog } from './FormDialog'
import { ModalCancelButton } from '../ui/ModalShell'
import type { QueueFollowForm } from './useQueueFollowForm'

// QueueDialog is the desktop shell of the shared follow-up form: the modal
// chrome around QueueFields. The form state rides in from the draft surface,
// so a breakpoint swap or session remount never drops typed prompts.
export function QueueDialog({ form, onClose }: { form: QueueFollowForm; onClose: () => void }) {
  return (
    <FormDialog
      label={`Chain new session after ${form.parentName}`}
      className="chain-dialog"
      dirty={form.dirty}
      saving={form.saving}
      onClose={onClose}
    >
      <QueueFields form={form} cancel={<ModalCancelButton disabled={form.saving} />} />
    </FormDialog>
  )
}
