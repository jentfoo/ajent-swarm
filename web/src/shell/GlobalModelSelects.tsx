import { useEffect, useId, useState } from 'react'
import type { ReactElement } from 'react'

import { models as modelsAPI } from '../api/endpoints'
import type { ModelState } from '../api/types'
import {
  setClassifierModel,
  setSubagentModel,
  setTitleModel,
  useSettings,
} from '../state/settingsStore'
import type { ModelField } from '../state/settingsStore'
import { ModelSelectOptions } from '../ui/ModelSelectOptions'

// GlobalModelSelects lists the swarm-level model pickers in one column: the
// session titling model swarm runs itself, then the two role models every
// ajent session on this machine starts with (sub-agent children, the
// permission classifier), which live in ajent's own user config. The options
// are the union of live sessions' model registries, fetched once and grouped
// per provider so same-named models stay distinguishable. An empty value
// means the default: each session names itself, a role follows the session
// model. A stored model no live registry lists stays visible, flagged missing
// once any registry exists to contradict it, and every consumer falls back on
// its own, so a stale value can never break a run. New sessions start with
// these, a running one adopts a change on /reload.
export function GlobalModelSelects(): ReactElement {
  const [options, setOptions] = useState<ModelState[]>([])

  useEffect(() => {
    let alive = true
    modelsAPI
      .options()
      // an older server may still answer null for an empty fleet
      .then((rows) => alive && setOptions(rows ?? []))
      .catch(() => {}) // no live sessions: only the defaults are offered
    return () => {
      alive = false
    }
  }, [])

  return (
    <>
      <GlobalModelSelect field="titleModel" label="Session titling model" options={options} />
      <GlobalModelSelect field="subagentModel" label="Sub-agent model" options={options} />
      <GlobalModelSelect
        field="classifierModel"
        label="Permission classifier model"
        options={options}
      />
      <p className="muted models-hint">
        New sessions start with the sub-agent and classifier models. A running session adopts a
        change on /reload.
      </p>
    </>
  )
}

// slot ties one model field to its cache flags and setter.
interface ModelSlot {
  saving: boolean
  error: string
  set: (model: string) => Promise<void>
}

// slots reads each model field's write state off the shared cache.
function slots(s: ReturnType<typeof useSettings>): Record<ModelField, ModelSlot> {
  return {
    titleModel: { saving: s.savingTitleModel, error: s.titleModelError, set: setTitleModel },
    subagentModel: {
      saving: s.savingSubagentModel,
      error: s.subagentModelError,
      set: setSubagentModel,
    },
    classifierModel: {
      saving: s.savingClassifierModel,
      error: s.classifierModelError,
      set: setClassifierModel,
    },
  }
}

const testIDs: Record<ModelField, string> = {
  titleModel: 'title-model-setting',
  subagentModel: 'subagent-model-setting',
  classifierModel: 'classifier-model-setting',
}

// GlobalModelSelect is one swarm-level model picker over the registry union.
// The role pickers stand down while ajent's config is unreadable, showing
// why, and a refused save surfaces under its own row without losing the
// stored selection.
function GlobalModelSelect({
  field,
  label,
  options,
}: {
  field: ModelField
  label: string
  options: ModelState[]
}): ReactElement {
  const errorId = useId()
  const state = useSettings()
  const stored = state[field]
  const slot = slots(state)[field]
  const role = field !== 'titleModel'
  // the role pickers share the ajent config read failure, the title picker
  // never shows it
  const configError = role ? state.roleModelsError : ''
  const error = slot.error !== '' ? slot.error : configError !== '' ? configError : state.loadError
  const available = options.some((m) => m.key === stored)

  return (
    <div className="setting-row text" data-testid={testIDs[field]}>
      <span className="setting-label">{label}</span>
      <select
        value={stored}
        disabled={slot.saving || !state.loaded || (role && state.roleModelsError !== '')}
        aria-label={label}
        aria-describedby={error === '' ? undefined : errorId}
        onChange={(ev) => void slot.set(ev.target.value)}
      >
        <option value="">Session model (default)</option>
        <ModelSelectOptions models={options} />
        {/* a stored-but-missing model stays visible until re-picked or dropped,
            flagged only once some registry exists to contradict it */}
        {stored !== '' && !available && (
          <option value={stored}>
            {stored}
            {options.length > 0 ? ' (missing)' : ''}
          </option>
        )}
      </select>
      {error !== '' && (
        <span className="error-text" id={errorId} role="alert">
          {error}
        </span>
      )}
    </div>
  )
}
