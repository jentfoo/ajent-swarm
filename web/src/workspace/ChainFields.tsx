import type { ReactElement, ReactNode } from 'react'

import { ChainLinkIcon } from '../ui/icons'
import { PromptEditor } from '../ui/PromptEditor'
import { sessionSource } from '../ui/promptSource'
import { FormActions } from '../ui/FormActions'
import type { ChainForm } from './useChainForm'
import { HandoffFields } from './HandoffFields'

// the footer's submit label
function chainSubmitLabel(editing: boolean, saving = false): string {
  if (saving) return editing ? 'Updating…' : 'Chaining…'
  return editing ? 'Update chain' : 'Chain sessions'
}

// ChainFields renders the shared chain editor body: the optional final
// prompt, the child prompt and the optional pre-delivery command, ending in
// the one editor-actions footer both shells share. Both shells (the desktop
// modal and the mobile pushed screen) render it verbatim, each passing its
// own cancel affordance.
export function ChainFields({
  form,
  cancel,
}: {
  form: ChainForm
  cancel?: ReactNode
}): ReactElement {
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
        <span className="chain-name-chip">{form.childName}</span>
      </h2>
      <p className="muted small-note">
        {form.parentName} runs first, then hands its final prompt&rsquo;s answer to {form.childName}{' '}
        when one is set.
      </p>

      <label className="prompt-field">
        Final prompt for {form.parentName} (optional)
        <PromptEditor
          rows={3}
          disabled={form.finalRunning}
          placeholder={`Ask ${form.parentName} one last thing. Its answer rides ${form.childName}'s prompt.`}
          value={form.finalPrompt}
          onChange={form.setFinalPrompt}
          source={sessionSource(form.parentId)}
          popoverClassName="prompt-pop"
        />
      </label>
      {form.finalRunning && (
        <p className="muted small-note">
          This prompt already runs, only the child prompt may change.
        </p>
      )}

      <label className="prompt-field">
        Prompt for {form.childName}
        <PromptEditor
          rows={4}
          placeholder={`What should ${form.childName} pick up? Empty continues from ${form.parentName}.`}
          value={form.childPrompt}
          onChange={form.setChildPrompt}
          source={sessionSource(form.childId)}
          popoverClassName="prompt-pop"
        />
      </label>

      <HandoffFields
        command={form.command}
        setCommand={form.setCommand}
        stopParent={form.stopParent}
        setStopParent={form.setStopParent}
        outputLeadsLabel={<>{form.childName}&rsquo;s prompt</>}
        idPrefix="chain"
      />

      {form.error && (
        <p className="error-text" role="alert">
          {form.error}
        </p>
      )}
      <FormActions
        cancel={cancel}
        submitLabel={chainSubmitLabel(form.editing, form.saving)}
        submitDisabled={form.saving}
      />
    </form>
  )
}
