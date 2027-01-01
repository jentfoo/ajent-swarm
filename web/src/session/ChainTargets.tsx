import type { ReactElement } from 'react'

import { chainCandidate, chainableSessions } from '../state/chainable'
import { useSwarm } from '../providers/swarm'
import { useSessionNamer } from '../hooks/useSessionLabel'

// chainPickerIntro is the one line above every chain target picker, desktop
// modal and mobile pushed screen alike.
export const chainPickerIntro = 'Pick the session that runs after this one:'

// ChainTargets lists the sessions a chain may deliver into: every reachable
// session except the parent itself and one-shots, minus the targets the
// server would refuse anyway. Both entry surfaces render it, the desktop
// settings menu inside its modal and mobile inside a pushed screen, so target
// picking stays one derivation.
export function ChainTargets({
  parentId,
  onPick,
  showEmpty = true,
}: {
  parentId: string
  onPick: (childId: string) => void
  // callers offering another path (a fresh-session launch) own their empty copy
  showEmpty?: boolean
}): ReactElement | null {
  const { sessions } = useSwarm()
  const nameFor = useSessionNamer()

  const targets = chainableSessions(sessions, parentId)
  if (targets.length === 0) {
    if (!showEmpty) return null
    // no candidate at all reads differently from every candidate chained away
    const anyCandidate = sessions.some((s) => chainCandidate(parentId, s))
    return (
      <p className="muted">
        {anyCandidate
          ? 'Every other live session is already chained or would close a loop.'
          : 'No other live sessions to chain into.'}
      </p>
    )
  }
  return (
    <div className="chain-targets" role="list" aria-label="Chain target sessions">
      {targets.map((s) => (
        // role=listitem rides a wrapper so the button keeps native semantics
        <div role="listitem" key={`${s.sessionId}:${s.pid ?? 0}`}>
          <button type="button" className="chain-target-row" onClick={() => onPick(s.sessionId)}>
            <span className="rail-name">{nameFor(s.sessionId)}</span>
            <span className="muted mono">{s.workspace ? ` · ${s.workspace}` : ''}</span>
          </button>
        </div>
      ))}
    </div>
  )
}
