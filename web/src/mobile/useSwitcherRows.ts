import { useMemo } from 'react'

import type { SavedSession } from '../api/types'
import { useAuth } from '../providers/auth'
import { useSwarm } from '../providers/swarm'
import { useAttention } from '../providers/workspace'
import { useLayoutProfile } from '../state/layoutProfile'
import { rankedOrder } from '../state/attention'
import { displayName } from '../lib/format'
import { buildSwitcherRows, markBlockedRecordings, type SwitcherRow } from './switcher'

// useSwitcherRows folds discovery plus the attention digest into the home
// launcher's rows through the shared switcher model, so order, badges and
// labels stay one derivation: the ranked order the workspace provider already
// anchored and clustered decides the alive rows, the same pipeline the
// desktop rail renders. The saved listing rides along so blocked recordings
// mark their rows, a fact the fleet listing does not carry.
export function useSwitcherRows(saved: SavedSession[]): SwitcherRow[] {
  const { sessions } = useSwarm()
  const { home } = useAuth()
  const { needs, waiting, working } = useAttention()
  const { profile } = useLayoutProfile()
  const pinnedSessionIds = profile.focused.pinnedSessionIds

  return useMemo(
    () =>
      markBlockedRecordings(
        buildSwitcherRows(
          sessions,
          (s) => displayName(s, home),
          [...needs, ...waiting, ...working],
          pinnedSessionIds,
          rankedOrder({ needs, waiting, working }),
        ),
        saved,
      ),
    [sessions, home, needs, waiting, working, pinnedSessionIds, saved],
  )
}
