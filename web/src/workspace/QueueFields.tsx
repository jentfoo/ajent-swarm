import type { ReactElement, ReactNode } from 'react'

import { ChainLinkIcon } from '../ui/icons'
import { PromptEditor } from '../ui/PromptEditor'
import { sessionSource, workspaceSource } from '../ui/promptSource'
import { FormActions } from '../ui/FormActions'
import { useAuth } from '../providers/auth'
import { ModelSelect, WorkspaceSelect } from '../ui/LaunchFormFields'
import type { QueueFollowForm } from './useQueueFollowForm'
import { HandoffFields } from './HandoffFields'

// QueueFields renders the shared follow-up form body: the optional final
// prompt, the required start prompt, the optional pre-delivery command and
// the launch facts for the session the submit creates, ending in the one
// editor-actions footer both shells share. Both shells (the desktop modal and
// the mobile pushed screen) render it verbatim, each passing its own cancel
// affordance.
export function QueueFields({
  form,
  cancel,
}: {
  form: QueueFollowForm
  cancel?: ReactNode
}): ReactElement {
  const { home } = useAuth()
  return (
    <form
      onSubmit={(ev) => {
        ev.preventDefault()
        void form.submit()
      }}
    >
      <h2 className="modal-title">
        <span className="chain-name-chip">{form.parentName}</span>
        <span className="chain-link" aria-hidden="true">
          <ChainLinkIcon size={14} />→
        </span>
        <span className="chain-name-chip">
          {form.name.trim() !== '' ? form.name.trim() : 'new session'}
        </span>
      </h2>
      <p className="muted small-note">
        Chaining a session launches right after {form.parentName} completes.
      </p>

      <label className="prompt-field">
        Final prompt for {form.parentName} (optional)
        <PromptEditor
          rows={3}
          placeholder={`Ask ${form.parentName} one last thing. Its answer rides the follow-up's start prompt.`}
          value={form.finalPrompt}
          onChange={form.setFinalPrompt}
          source={sessionSource(form.parentId)}
          popoverClassName="prompt-pop"
        />
      </label>

      <label className="prompt-field">
        Session start prompt (required)
        <PromptEditor
          rows={4}
          placeholder={`What should the follow-up session begin with once ${form.parentName} finishes?`}
          value={form.startPrompt}
          onChange={form.setStartPrompt}
          source={workspaceSource(form.workspace)}
          popoverClassName="prompt-pop"
        />
      </label>

      <HandoffFields
        command={form.command}
        setCommand={form.setCommand}
        stopParent={form.stopParent}
        setStopParent={form.setStopParent}
        outputLeadsLabel="the start prompt"
        idPrefix="queue"
      />

      <h3 className="section-title">Follow-up session</h3>
      <label className="prompt-field">
        Session name (optional)
        <input
          placeholder="Labels it in the rail and switcher; empty names it from the start prompt"
          value={form.name}
          onChange={(ev) => form.setName(ev.target.value)}
        />
      </label>
      <WorkspaceSelect
        form={form}
        workspaceOptions={form.workspaceOptions}
        home={home}
        customPathTestId="queue-custom-workspace"
      />
      <ModelSelect form={form} models={form.models} />

      {form.error && (
        <p className="error-text" role="alert">
          {form.error}
        </p>
      )}
      <FormActions
        cancel={cancel}
        submitLabel={form.saving ? 'Chaining…' : 'Chain new session'}
        submitDisabled={form.saving || form.pending}
      />
    </form>
  )
}
