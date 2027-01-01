import { useMemo, useState } from 'react'

import { draftsEqual } from './jobDraft'
import type { DraftErrors, JobDraft } from './jobDraft'

interface JobDraftForm {
  // source pins what this mount opened with: the discard guard compares typed
  // content against it, so poll refreshes of the stored row never tip it, and
  // a duplicate seed opens clean until something is actually typed
  source: JobDraft
  draft: JobDraft
  patch: (fields: Partial<JobDraft>) => void
  errors: DraftErrors
  // true once a close would lose typed content
  dirty: boolean
  saving: boolean
  saveError: string
  setSaving: (v: boolean) => void
  setSaveError: (v: string) => void
}

// useJobDraftForm is the one draft state behind the job editor and the queue
// composer: the seed pins the source, the validator runs per draft, and the
// saving story rides beside them so both forms keep one shape.
export function useJobDraftForm(
  seed: JobDraft,
  validate: (draft: JobDraft) => DraftErrors,
): JobDraftForm {
  const [source] = useState<JobDraft>(() => seed)
  const [draft, setDraft] = useState<JobDraft>(source)
  const errors: DraftErrors = useMemo(() => validate(draft), [draft, validate])
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const patch = (fields: Partial<JobDraft>) => setDraft((d) => ({ ...d, ...fields }))

  return {
    source,
    draft,
    patch,
    errors,
    dirty: !draftsEqual(draft, source),
    saving,
    saveError,
    setSaving,
    setSaveError,
  }
}
