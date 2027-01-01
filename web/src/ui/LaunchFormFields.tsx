import type { LaunchRequest, LaunchResult, ModelState } from '../api/types'
import { tildePath } from '../lib/format'
import { ModelSelectOptions } from './ModelSelectOptions'

// LaunchTarget is the launch body a surface owns: the mode plus its optional
// target. Workspace and model come from the shared form state.
export type LaunchTarget = Pick<LaunchRequest, 'mode' | 'target'>

export interface LaunchFormController {
  workspaceChoice: string // '' reveals the custom path input
  setWorkspaceChoice: (choice: string) => void
  customWorkspace: string
  setCustomWorkspace: (path: string) => void
  workspace: string // the resolved pick: the chosen option, or the custom path
  model: string // '' rides ajent's default
  setModel: (key: string) => void
  busy: boolean
  error: string
  // launch posts one request built from the form state, it resolves the launch
  // result, or null with the error already surfaced. Busy holds through a
  // success because every caller navigates away on it. An automatic group
  // announces through the launch stack before the caller navigates.
  launch: (target: LaunchTarget) => Promise<LaunchResult | null>
}

// WorkspaceSelect is the working-directory picker both launch forms share,
// with the custom-path reveal when no known workspace is chosen.
export function WorkspaceSelect({
  form,
  workspaceOptions,
  home,
  customPathTestId,
}: {
  form: Pick<
    LaunchFormController,
    'workspaceChoice' | 'setWorkspaceChoice' | 'customWorkspace' | 'setCustomWorkspace'
  >
  workspaceOptions: string[]
  home: string | undefined
  customPathTestId?: string
}) {
  return (
    <>
      <label>
        Working directory
        <select
          value={form.workspaceChoice}
          onChange={(ev) => form.setWorkspaceChoice(ev.target.value)}
        >
          <option value="">Custom path…</option>
          {workspaceOptions.map((w) => (
            <option key={w} value={w}>
              {tildePath(w, home)}
            </option>
          ))}
        </select>
      </label>
      {form.workspaceChoice === '' && (
        <label>
          Directory path
          <input
            placeholder="/home/you/project"
            value={form.customWorkspace}
            onChange={(ev) => form.setCustomWorkspace(ev.target.value)}
            data-testid={customPathTestId}
          />
        </label>
      )}
    </>
  )
}

// ModelSelect is the model picker both launch forms share.
export function ModelSelect({
  form,
  models,
}: {
  form: Pick<LaunchFormController, 'model' | 'setModel'>
  models: ModelState[]
}) {
  return (
    <label>
      Model
      <select value={form.model} onChange={(ev) => form.setModel(ev.target.value)}>
        <option value="">ajent default</option>
        <ModelSelectOptions models={models} />
      </select>
    </label>
  )
}
