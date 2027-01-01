import type { ReactElement, ReactNode } from 'react'

interface HandoffFieldsProps {
  command: string
  setCommand: (v: string) => void
  stopParent: boolean
  setStopParent: (v: boolean) => void
  // the note's tail naming what the command's output leads, the child prompt
  // on the chain form, the start prompt on the follow-up form
  outputLeadsLabel: ReactNode
  // ids stay unique per form, both shells can mount beside another
  idPrefix: string
}

// HandoffFields is the pre-delivery block the chain and follow-up forms
// share: the optional pre-run command with its note, and the stop-parent
// checkbox with its note.
export function HandoffFields({
  command,
  setCommand,
  stopParent,
  setStopParent,
  outputLeadsLabel,
  idPrefix,
}: HandoffFieldsProps): ReactElement {
  return (
    <>
      <label className="prompt-field">
        Pre-run command (optional)
        <input
          placeholder="e.g. git status --short"
          value={command}
          onChange={(ev) => setCommand(ev.target.value)}
        />
      </label>
      {command.trim() !== '' && (
        <p className="muted small-note">
          Runs via sh -c just before the handoff, its output leading {outputLeadsLabel}.
        </p>
      )}

      <span className="check-row">
        <input
          type="checkbox"
          id={`${idPrefix}-stop-parent`}
          checked={stopParent}
          onChange={(ev) => setStopParent(ev.target.checked)}
        />
        <label htmlFor={`${idPrefix}-stop-parent`}>
          Stop the parent session once the child starts
        </label>
      </span>
      {stopParent && (
        <p className="muted small-note">
          The parent stops once the handoff lands. A held seat keeps it running.
        </p>
      )}
    </>
  )
}
