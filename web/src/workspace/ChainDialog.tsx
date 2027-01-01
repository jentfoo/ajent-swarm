import { ChainFields } from './ChainFields'
import { FormDialog } from './FormDialog'
import { ModalCancelButton } from '../ui/ModalShell'
import type { ChainForm } from './useChainForm'

// ChainDialog is the desktop shell of the shared chain form: the modal chrome
// around ChainFields. The form state rides in from the draft surface, so a
// breakpoint swap or session remount never drops typed prompts.
export function ChainDialog({ form, onClose }: { form: ChainForm; onClose: () => void }) {
  return (
    <FormDialog
      label={`Chain ${form.childName} after ${form.parentName}`}
      className="chain-dialog"
      dirty={form.dirty}
      saving={form.saving}
      onClose={onClose}
    >
      <ChainFields form={form} cancel={<ModalCancelButton disabled={form.saving} />} />
    </FormDialog>
  )
}
