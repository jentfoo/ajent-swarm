import { useArmedConfirm } from '../hooks/useArmedConfirm'
import { useStop } from '../hooks/useStop'

// SessionStopButton is the explicit exit control on every live card, armed
// before it fires: the first click asks "Stop?", a second within the window
// stops. The card's own instance goes down, the pid naming it among twins.
// `busyLabel` renames the in-flight text for surfaces whose copy differs.
export function SessionStopButton({
  sessionId,
  pid,
  busyLabel,
}: {
  sessionId: string
  pid?: number
  busyLabel?: string
}) {
  const { stop, stoppingId, error } = useStop()
  const confirm = useArmedConfirm(() => void stop(sessionId, pid), {
    disabled: stoppingId !== null,
  })

  return (
    <>
      <button
        type="button"
        className={`danger${confirm.armed ? ' armed' : ''}`}
        onClick={confirm.onClick}
        onBlur={confirm.onBlur}
        disabled={stoppingId !== null}
      >
        {stoppingId === sessionId && busyLabel !== undefined
          ? busyLabel
          : confirm.armed
            ? 'Stop?'
            : 'Stop'}
      </button>
      {error && <span className="error-text">{error}</span>}
    </>
  )
}
