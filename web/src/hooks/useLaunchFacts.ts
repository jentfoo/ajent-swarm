import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { fleet } from '../api/endpoints'
import type { ModelState, SavedSession, SessionStatus } from '../api/types'
import { childEnded } from '../api/types'
import { useLatestRequest } from './primitives/useLatestRequest'
import { useSwarm } from '../providers/swarm'
import { useModelOptions } from '../state/fleetOptions'

export interface LaunchFacts {
  // recorded sessions most recently used first, resume pickers and the
  // workspace suggestions both read this one listing
  saved: SavedSession[]
  // one row per distinct model key across live sessions, sorted by key
  // grouped selects render these through ui/ModelSelectOptions
  models: ModelState[]
  // workspaces of every seen session, most recently used first: a live
  // session's last turn end (or exit) lifts its workspace above the saved
  // listing's newest recording for it, ties order by path
  workspaceOptions: string[]
  // refreshSaved re-reads the recorded listing in place, pull-to-refresh uses
  // it so a new recording shows without waiting out a remount
  refreshSaved: () => Promise<void>
}

// workspaceOrder ranks every seen workspace most recently used first: one
// entry per workspace holding its freshest fact, the saved listing's newest
// recording as the base and a live row's last turn end (or exit) lifting it
// when newer. The listing is answered updated-first, so first sight holds
// each workspace's top time; unknown times tie out by path.
export function workspaceOrder(sessions: SessionStatus[], saved: SavedSession[]): string[] {
  const best = new Map<string, number>()
  for (const s of saved) {
    if (s.workspace && !best.has(s.workspace)) best.set(s.workspace, s.updatedMs ?? 0)
  }
  for (const s of sessions) {
    if (!s.workspace) continue
    const t = s.lastTurnEnd ?? s.exitedAt ?? 0
    if ((best.get(s.workspace) ?? -1) < t) best.set(s.workspace, t)
  }
  return [...best.entries()]
    .sort(([wa, ta], [wb, tb]) => tb - ta || (wa < wb ? -1 : wa > wb ? 1 : 0))
    .map(([w]) => w)
}

// useSavedSessions reads the recorded listing: fetched on mount and re-read
// when live membership changes, an exit commits a transcript's final writes
// and a launch creates one, anything between is only stale in facts the
// roster already carries. The first read waits for the roster, whose
// composition may change it at once.
export function useSavedSessions(): {
  saved: SavedSession[]
  refreshSaved: () => Promise<void>
} {
  const { sessions, sessionsLoaded } = useSwarm()
  const [saved, setSaved] = useState<SavedSession[]>([])

  // each read aborts its predecessor and only the newest may commit: a reply
  // resolving after a newer read must never overwrite the newer listing
  const latest = useLatestRequest()

  const refreshSaved = useCallback(() => {
    return latest
      .run((signal) => fleet.saved(signal))
      .then((rows) => {
        if (rows !== null) setSaved(rows)
      })
      .catch(() => {
        // keep the current rows, a refused read retries on the next pull
      })
  }, [latest])

  const liveSig = useMemo(
    () =>
      sessions
        .filter((s) => !childEnded(s.state))
        .map((s) => s.sessionId)
        .sort()
        .join(' '),
    [sessions],
  )
  const seenSigRef = useRef<string | null>(null)
  useEffect(() => {
    if (!sessionsLoaded) return
    const seen = seenSigRef.current
    seenSigRef.current = liveSig
    if (seen !== null && seen === liveSig) return
    void refreshSaved()
  }, [refreshSaved, sessionsLoaded, liveSig])

  return { saved, refreshSaved }
}

// useWorkspaceOptions ranks every seen workspace most recently used first,
// the pure workspaceOrder over the live roster and one saved listing.
export function useWorkspaceOptions(saved: SavedSession[]): string[] {
  const { sessions } = useSwarm()
  return useMemo(() => workspaceOrder(sessions, saved), [sessions, saved])
}

// useLaunchFacts gathers what the launch surfaces suggest from: known
// workspaces across live and saved sessions, the deduped model listing, and
// the saved rows resume pickers render. Reads are best effort, a refused one
// leaves that section empty instead of blocking a form.
export function useLaunchFacts(): LaunchFacts {
  const { models } = useModelOptions()
  const { saved, refreshSaved } = useSavedSessions()
  const workspaceOptions = useWorkspaceOptions(saved)

  return { saved, models, workspaceOptions, refreshSaved }
}
