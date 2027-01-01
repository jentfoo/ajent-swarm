import { useCallback } from 'react'
import type { FormEvent } from 'react'

import { describeError } from '../api/errors'
import { jobsApi } from '../api/endpoints'
import type { Job, ToolState } from '../api/types'
import { PromptEditor } from '../ui/PromptEditor'
import { workspaceSource } from '../ui/promptSource'
import { defaultDraft, queuePayload, validateDraft } from './jobDraft'
import type { JobDraft } from './jobDraft'
import { TriggerCommandFields } from './TriggerCommandFields'
import { FieldError, JobFactsFields } from './JobFactsFields'
import { useJobDraftForm } from './useJobDraftForm'
import { JobFormShell } from './JobFormShell'

// QueueComposer is the short form behind the Queue action: one prompt parked
// until its provider has been quiet for a minute, then run once in a fresh
// session that stays open for review. Launch facts render through the block
// the job editor shares, the fixed policy reads as quiet text since the
// server owns it.
export function QueueComposer({
  workspaces,
  models,
  toolOptions,
  onQueued,
  onCancel,
}: {
  workspaces: string[]
  models: string[]
  toolOptions: ToolState[] // live union; may be empty when nothing serves
  onQueued: (job: Job) => void
  onCancel: () => void
}) {
  // the queue always wants a prompt, unlike the editor's optional one
  const validate = useCallback((d: JobDraft) => {
    const found = validateDraft(d)
    if (d.prompt.trim() === '') found.prompt = 'Prompt is required.'
    return found
  }, [])
  const { draft, patch, errors, dirty, saving, saveError, setSaving, setSaveError } =
    useJobDraftForm(defaultDraft(), validate)

  const save = async (ev: FormEvent) => {
    ev.preventDefault()
    if (saving || Object.keys(errors).length > 0) return
    setSaving(true)
    setSaveError('')
    try {
      const job = await jobsApi.queue(queuePayload(draft))
      onQueued(job)
    } catch (err) {
      setSaveError(describeError(err, 'Queuing the prompt failed.'))
      setSaving(false)
    }
  }

  return (
    <JobFormShell
      label="Queue a prompt"
      dirty={dirty}
      saving={saving}
      onClose={onCancel}
      onSubmit={save}
      submitLabel="Queue prompt"
      submitDisabled={saving || Object.keys(errors).length > 0}
    >
      <h2 className="modal-title">Queue a prompt</h2>

      <div className="form-grid">
        <JobFactsFields
          draft={draft}
          patch={patch}
          errors={errors}
          workspaces={workspaces}
          models={models}
          toolOptions={toolOptions}
        />
      </div>

      <h3 className="section-title">Prompt</h3>
      <label className="prompt-field">
        Prompt
        <PromptEditor
          rows={8}
          placeholder="What should ajent do once the fleet is idle?"
          value={draft.prompt}
          onChange={(prompt) => patch({ prompt })}
          source={workspaceSource(draft.workspace)}
          popoverClassName="prompt-pop"
          aria-invalid={errors.prompt !== undefined}
        />
        {errors.prompt && <FieldError text={errors.prompt} />}
      </label>

      <h3 className="section-title">Pre-run command (optional)</h3>
      <TriggerCommandFields draft={draft} patch={patch} errors={errors} label="Pre-run command" />

      <p className="muted small-note">
        Runs once its provider has been quiet for a minute. Delete the row to cancel.
      </p>

      {saveError && (
        <p className="error-text" role="alert">
          {saveError}
        </p>
      )}
    </JobFormShell>
  )
}
