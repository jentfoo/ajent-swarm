import { ChildState } from '../api/types'
import type { SessionStatus } from '../api/types'

// reachableSession reports whether a pane can stream the session right now:
// connected (online) or active (reconnecting, e.g. just launched, or running).
// The shell's Tile button tiles exactly this set.
export function reachableSession(s: SessionStatus): boolean {
  return s.state === ChildState.Online || s.state === ChildState.Reconnecting || s.running
}

// chainCandidate reports whether a row is eligible to take a delivery before
// the registry checks: not the parent, not a one-shot, reachable now.
export function chainCandidate(parentId: string, s: SessionStatus): boolean {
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
