import { useCallback } from 'react'
import type { ComponentProps } from 'react'

import { describeError } from '../api/errors'
import { groupsApi, sessions as sessionAPI } from '../api/endpoints'
import type { Toasts } from '../ui/Toasts'
import { useToasts } from '../ui/useToasts'
import { useAuth } from '../providers/auth'
import { useSwarm } from '../providers/swarm'
import { tildePath } from '../lib/format'

// useGroupWrites is the one grouping write path every surface shares: the
// drop's join and the editor's rename, recolor, remove and dissolve.
// A success refreshes this device's listing and digest at once, then runs
// done; a refusal reports through the toast stack the hook owns and changes
// nothing server-side, so it never refreshes. Surfaces spread `toasts` onto
// <Toasts>, so no surface can mount a grouping write without its reports.
export interface GroupWrites {
  // the anchor keeps its group and every named session joins it alone: one id
  // pairs through the single write, a carried selection moves in one batch
  group: (anchorId: string, others: readonly string[], done?: () => void) => void
  // every named session moves into one new group, former groups keep the rest
  groupSessions: (sessionIds: string[], done?: () => void) => void
  // resolves false when the server refuses the write, so state a caller held
  // against the attempt can release
  rename: (groupId: string, name: string) => Promise<boolean>
  recolor: (groupId: string, color: number) => void
  removeMember: (sessionId: string, done?: () => void) => void
  dissolve: (groupId: string, done?: () => void) => void
  // one dissolve per named group, refreshed together once they all settle
  dissolveGroups: (groupIds: string[], done?: () => void) => void
  toasts: ComponentProps<typeof Toasts>
}

export function useGroupWrites(): GroupWrites {
  const { refreshSessions, refreshAttention } = useSwarm()
  const { home } = useAuth()
  const { toasts, pushToast, dismissToast, pauseToast, resumeToast } = useToasts()

  // run resolves whether the write landed: success refreshes, runs done and
  // resolves true, a refusal toasts and resolves false
  const run = useCallback(
    (fallback: string, action: () => Promise<unknown>, done?: () => void): Promise<boolean> =>
      action()
        .then(() => Promise.all([refreshSessions(), refreshAttention()]))
        .then(() => {
          done?.()
          return true
        })
        .catch((err: unknown) => {
          pushToast(describeError(err, fallback), 'error')
          return false
        }),
    [pushToast, refreshSessions, refreshAttention],
  )

  const group = useCallback(
    (anchorId: string, others: readonly string[], done?: () => void) =>
      run(
        'Grouping the sessions failed.',
        () => {
          // one rider keeps the pair write; a carried selection moves whole in
          // one batch, so every member lands together or the refusal explains
          return others.length === 1
            ? sessionAPI.group(anchorId, others[0])
            : sessionAPI.groupMany(anchorId, others)
        },
        done,
      ),
    [run],
  )
  const groupSessions = useCallback(
    (sessionIds: string[], done?: () => void) =>
      run('Grouping the sessions failed.', () => groupsApi.create(sessionIds), done),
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
  // the batch settles every dissolve before one refresh, so the rows never
  // land between groups; each pause announces once even when groups share a
  // workspace, and a partial refusal still refreshes what succeeded
  const dissolveGroups = useCallback(
    (groupIds: string[], done?: () => void) => {
      void Promise.allSettled(groupIds.map((id) => groupsApi.dissolve(id)))
        .then(async (results) => {
          const paused = new Set<string>()
          const failed: unknown[] = []
          for (const result of results) {
            if (result.status === 'rejected') {
              failed.push(result.reason)
              continue
            }
            const workspace = result.value?.pausedWorkspace
            if (workspace !== undefined && workspace !== '') paused.add(workspace)
          }
          for (const workspace of paused) announcePause(workspace)
          await Promise.all([refreshSessions(), refreshAttention()])
          if (failed.length > 0) {
            pushToast(describeError(failed[0], 'Dissolving the groups failed.'), 'error')
            return
          }
          done?.()
        })
        .catch((err: unknown) =>
          pushToast(describeError(err, 'Dissolving the groups failed.'), 'error'),
        )
    },
    [announcePause, pushToast, refreshSessions, refreshAttention],
  )

  return {
    group,
    groupSessions,
    rename,
    recolor,
    removeMember,
    dissolve,
    dissolveGroups,
    toasts: { toasts, onDismiss: dismissToast, onPause: pauseToast, onResume: resumeToast },
  }
}
