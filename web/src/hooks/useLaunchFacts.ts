import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { fleet, models as modelsAPI } from '../api/endpoints'
import type { ModelState, SavedSession, SessionStatus } from '../api/types'
import { childEnded } from '../api/types'
import { useSwarm } from '../providers/swarm'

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

// useLaunchFacts gathers what the launch surfaces suggest from: known
// workspaces across live and saved sessions, the deduped union of live model
// registries, and the saved rows resume pickers render. Reads are best
// effort, a refused one leaves that section empty instead of blocking a form.
export function useLaunchFacts(): LaunchFacts {
  const { sessions, sessionsLoaded } = useSwarm()
  const [saved, setSaved] = useState<SavedSession[]>([])
  const [models, setModels] = useState<ModelState[]>([])

  // each read aborts its predecessor and only the newest may commit: a reply
  // resolving after a newer read must never overwrite the newer listing
  const savedSeqRef = useRef(0)
  const savedAbortRef = useRef<AbortController | null>(null)
  useEffect(() => () => savedAbortRef.current?.abort(), [])

  const refreshSaved = useCallback(() => {
    const seq = ++savedSeqRef.current
    savedAbortRef.current?.abort()
    const controller = new AbortController()
    savedAbortRef.current = controller
    return fleet
      .saved(controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted && seq === savedSeqRef.current) setSaved(rows)
      })
      .catch(() => {
        // keep the current rows, a refused read retries on the next pull
      })
  }, [])

  // The listing re-reads when live membership changes and otherwise serves
  // the cache: an exit commits a transcript's final writes and a launch
  // creates one, anything between is only stale in facts the roster already
  // carries. The first read waits for the roster, whose composition may
  // change it at once.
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

  useEffect(() => {
    let alive = true
    modelsAPI
      .options()
      // the server unions every live registry by key, an empty fleet answers null
      .then((rows) => alive && setModels(rows ?? []))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  const workspaceOptions = useMemo(() => workspaceOrder(sessions, saved), [sessions, saved])

  return { saved, models, workspaceOptions, refreshSaved }
}
