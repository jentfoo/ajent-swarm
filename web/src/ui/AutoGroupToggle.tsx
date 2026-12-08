import { useId } from 'react'
import type { ReactElement } from 'react'

import { setAutoGroup, useSettings } from '../state/settingsStore'

// AutoGroupToggle is the swarm-level switch over launch-time directory
// grouping: new launches join the live sessions of their workspace. Off stands
// down future launches only, groups already formed stay, and turning it on
// also clears the per-directory pauses a dissolve left behind.
export function AutoGroupToggle({ hint = false }: { hint?: boolean }): ReactElement {
  const id = useId()
  const errorId = `${id}-error`
  const hintId = `${id}-hint`
  const { autoGroup, loaded, loadError, savingAutoGroup, autoGroupError } = useSettings()
  const busy = savingAutoGroup || !loaded
  const error = autoGroupError !== '' ? autoGroupError : loadError
  const describedBy = [hint ? hintId : '', error === '' ? '' : errorId]
    .filter((part) => part !== '')
    .join(' ')

  return (
    <div className="setting-row check-setting" data-testid="auto-group-setting">
      <span className="check-row">
        <input
          type="checkbox"
          id={id}
          checked={autoGroup}
          disabled={busy}
          aria-describedby={describedBy === '' ? undefined : describedBy}
          onChange={(ev) => void setAutoGroup(ev.target.checked)}
        />
        <label
          htmlFor={id}
          title="New launches join live sessions from the same directory. Turning this on also resumes paused directories."
        >
          Group new launches in the same directory
        </label>
      </span>
      {hint && (
        <span className="muted check-hint" id={hintId}>
          New launches join live sessions from the same directory. Existing groups stay. Turning
          this on also resumes paused directories.
        </span>
      )}
      {error !== '' && (
        <span className="error-text" id={errorId} role="alert">
          {error}
        </span>
      )}
    </div>
  )
}
