import type { ReactElement } from 'react'

import { QueueFields, queueSubmitLabel } from '../workspace/QueueFields'
import type { QueueFollowForm } from '../workspace/useQueueFollowForm'
import { PushedScreen } from './PushedScreen'

// QueueScreen is the mobile shell of the shared follow-up form: the queue
// draft rendered as a pushed screen, so platform back and the overlay stack
// treat it like every other mobile layer. The dirty guard confirms before
// dropping typed prompts, the same contract the desktop modal's shell keeps.
// The form state rides in from the draft surface, so a breakpoint swap never
// drops it.
export function QueueScreen({
  form,
  onClose,
}: {
  form: QueueFollowForm
  onClose: () => void
}): ReactElement {
  return (
    <PushedScreen
      title={`Chain new session after ${form.parentName}`}
      dirty={form.dirty || undefined}
      onClose={() => {
        if (!form.saving) onClose()
      }}
    >
      <div className="settings-screen-body">
        <QueueFields
          form={form}
          footer={
            <div className="editor-actions">
              <span className="spacer" style={{ flex: 1 }} />
              <button className="primary" type="submit" disabled={form.saving || form.pending}>
                {form.saving ? 'Chaining…' : queueSubmitLabel()}
              </button>
            </div>
          }
        />
      </div>
    </PushedScreen>
  )
}
