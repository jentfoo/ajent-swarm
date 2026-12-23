import { useMemo } from 'react'

import type { SavedSession } from '../api/types'
import { useAuth } from '../providers/auth'
import { useSwarm } from '../providers/swarm'
import { useWorkspace } from '../providers/workspace'
import { displayName } from '../session/names'
import { buildSwitcherRows, markBlockedRecordings, type SwitcherRow } from './switcher'

// useSwitcherRows folds discovery plus the attention digest into the home
// launcher's rows through the shared switcher model, so order, badges and
// labels stay one derivation. The saved listing rides along so blocked
// recordings mark their rows, a fact the fleet listing does not carry.
export function useSwitcherRows(saved: SavedSession[]): SwitcherRow[] {
  const { sessions } = useSwarm()
  const { home } = useAuth()
  const { needs, waiting, working, pinnedSessionIds } = useWorkspace()

  return useMemo(
    () =>
      markBlockedRecordings(
        buildSwitcherRows(
          sessions,
          (s) => displayName(s, home),
          [...needs, ...waiting, ...working],
          pinnedSessionIds,
        ),
        saved,
      ),
    [sessions, home, needs, waiting, working, pinnedSessionIds, saved],
  )
}
