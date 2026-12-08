import { useEffect, useId, useState } from 'react'
import type { ReactElement } from 'react'

import { models as modelsAPI } from '../api/endpoints'
import type { ModelState } from '../api/types'
import { setTitleModel, useSettings } from '../state/settingsStore'
import { ModelSelectOptions } from '../ui/ModelSelectOptions'

// TitleModelSelect is the swarm-level session titling model picker. The
// options are the union of live sessions' model registries, grouped per
// provider so same-named models stay distinguishable, an empty value means
// each session names itself with its own model. A stored model that has gone
// missing stays visible flagged as missing, and the titler itself falls back
// to the default when a run with it fails, so a stale value can never break
// titling.
export function TitleModelSelect(): ReactElement {
  const errorId = useId()
  const [options, setOptions] = useState<ModelState[]>([])
  const { titleModel: stored, loaded, loadError, savingTitleModel, titleModelError } = useSettings()
  const error = titleModelError !== '' ? titleModelError : loadError

  useEffect(() => {
    let alive = true
    modelsAPI
      .options()
      // an older server may still answer null for an empty fleet
      .then((rows) => alive && setOptions(rows ?? []))
      .catch(() => {}) // no live sessions: only the default is offered
    return () => {
      alive = false
    }
  }, [])

  const available = options.some((m) => m.key === stored)

  return (
    <div className="setting-row text" data-testid="title-model-setting">
      <span className="setting-label">Session titling model</span>
      <select
        value={stored}
        disabled={savingTitleModel || !loaded}
        aria-label="Session titling model"
        aria-describedby={error === '' ? undefined : errorId}
        onChange={(ev) => void setTitleModel(ev.target.value)}
      >
        <option value="">Session model (default)</option>
        <ModelSelectOptions models={options} />
        {/* a stored-but-missing model stays visible until retitled or dropped */}
        {stored !== '' && !available && <option value={stored}>{stored} (missing)</option>}
      </select>
      {error !== '' && (
        <span className="error-text" id={errorId} role="alert">
          {error}
        </span>
      )}
    </div>
  )
}
