import type { ReactElement } from 'react'

import type { SessionStatus } from '../api/types'
import { useSwarm } from '../providers/swarm'
import { useSessionNamer } from '../session/useSessionLabel'
import { reachableSession } from './TileWorkspace'

// chainPickerIntro is the one line above every chain target picker, desktop
// modal and mobile pushed screen alike.
export const chainPickerIntro = 'Pick the session that runs after this one:'

// chainCandidate reports whether a row is eligible to take a delivery before
// the registry checks: not the parent, not a one-shot, reachable now.
function chainCandidate(parentId: string, s: SessionStatus): boolean {
  return s.sessionId !== parentId && s.oneshot !== true && reachableSession(s)
}

// chainableSessions derives the sessions a chain from parentId may deliver
// into: every candidate except one already taking a live delivery and one
// whose link would close a loop behind the parent. Mirrors CreateChain's
// conflict and cycle checks, keep in step.
export function chainableSessions(sessions: SessionStatus[], parentId: string): SessionStatus[] {
  // one live delivery per session, so the inbound fold is both the occupied
  // fact and the edge the cycle walk climbs. A failed inbound link keeps its
  // fold for the notice window while the registry treats it as dead.
  const inbound = new Map(
    sessions.map((s) => [s.sessionId, s.chainedOnFailed ? undefined : s.chainedOn]),
  )
  return sessions.filter(
    (s) =>
      chainCandidate(parentId, s) &&
      inbound.get(s.sessionId) === undefined &&
      !chainClosesLoop(inbound, parentId, s.sessionId),
  )
}

// chainClosesLoop reports whether a parent-to-child link would feed itself:
// climbing the live inbound links above the parent reaches the child. The
// registry holds no cycles, the hop bound only fences a corrupt fold.
// Mirrors chainCycleLocked, keep in step.
function chainClosesLoop(
  inbound: ReadonlyMap<string, string | undefined>,
  parentId: string,
  childId: string,
): boolean {
  let cur = parentId
  for (let hop = 0; hop <= inbound.size; hop++) {
    const up = inbound.get(cur)
    if (up === undefined) return false
    if (up === childId) return true
    cur = up
  }
  return true
}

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
