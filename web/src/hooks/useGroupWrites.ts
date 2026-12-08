import { useCallback } from 'react'
import type { ComponentProps } from 'react'

import { describeError } from '../api/errors'
import { groupsApi, sessions as sessionAPI } from '../api/endpoints'
import type { Toasts } from './Toasts'
import { useToasts } from './useToasts'
import { useAuth } from '../providers/auth'
import { useSwarm } from '../providers/swarm'
import { tildePath } from '../session/names'

// useGroupWrites is the one grouping write path every surface shares: the
// drop's join-or-merge and the editor's rename, recolor, remove and dissolve.
// A success refreshes this device's listing and digest at once, then runs
// done; a refusal reports through the toast stack the hook owns and changes
// nothing server-side, so it never refreshes. Surfaces spread `toasts` onto
// <Toasts>, so no surface can mount a grouping write without its reports.
export interface GroupWrites {
  // the first session anchors, the second joins or merges into its group
  group: (anchorId: string, otherId: string, done?: () => void) => void
  rename: (groupId: string, name: string) => void
  recolor: (groupId: string, color: number) => void
  removeMember: (sessionId: string, done?: () => void) => void
  dissolve: (groupId: string, done?: () => void) => void
  toasts: ComponentProps<typeof Toasts>
}

export function useGroupWrites(): GroupWrites {
  const { refreshSessions, refreshAttention } = useSwarm()
  const { home } = useAuth()
  const { toasts, pushToast, dismissToast, pauseToast, resumeToast } = useToasts()

  const run = useCallback(
    (fallback: string, action: () => Promise<unknown>, done?: () => void) => {
      void action()
        .then(() => Promise.all([refreshSessions(), refreshAttention()]))
        .then(() => done?.())
        .catch((err: unknown) => pushToast(describeError(err, fallback), 'error'))
    },
    [pushToast, refreshSessions, refreshAttention],
  )

  const group = useCallback(
    (anchorId: string, otherId: string, done?: () => void) =>
      run('Grouping the sessions failed.', () => sessionAPI.group(anchorId, otherId), done),
    [run],
  )
  const rename = useCallback(
    (groupId: string, name: string) =>
      run('Renaming the group failed.', () => groupsApi.update(groupId, { name })),
    [run],
  )
  const recolor = useCallback(
    (groupId: string, color: number) =>
      run('Recoloring the group failed.', () => groupsApi.update(groupId, { color })),
    [run],
  )
  const announcePause = useCallback(
    (paused: string | undefined) => {
      if (paused === undefined || paused === '') return
      pushToast(
        `Auto-grouping paused for ${tildePath(paused, home)}. Group sessions manually to resume.`,
      )
    },
    [pushToast, home],
  )

  const removeMember = useCallback(
    (sessionId: string, done?: () => void) =>
      run(
        'Removing the session from its group failed.',
        async () => {
          const reply = await groupsApi.removeMember(sessionId)
          announcePause(reply?.pausedWorkspace)
        },
        done,
      ),
    [run, announcePause],
  )
  const dissolve = useCallback(
    (groupId: string, done?: () => void) =>
      run(
        'Dissolving the group failed.',
        async () => {
          const reply = await groupsApi.dissolve(groupId)
          announcePause(reply?.pausedWorkspace)
        },
        done,
      ),
    [run, announcePause],
  )

  return {
    group,
    rename,
    recolor,
    removeMember,
    dissolve,
    toasts: { toasts, onDismiss: dismissToast, onPause: pauseToast, onResume: resumeToast },
  }
}
