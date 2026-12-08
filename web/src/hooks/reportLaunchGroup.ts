import { ApiError } from '../api/client'
import { groupsApi, settings } from '../api/endpoints'
import type { LaunchGroup, LaunchGroupReason, LaunchResult } from '../api/types'
import { tildePath } from '../session/names'
import { notifyLaunchToast } from '../providers/launchToasts'

// alreadyGone reports a refusal for a group that no longer exists: the undo
// tolerates racing the same dissolve from another browser.
function alreadyGone(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'group_not_found'
}

// skippedText explains a launch the directory rules left ungrouped, so a
// switch that stood down never reads as a broken one. Paths render in display
// form, $HOME folded to ~.
function skippedText(reason: LaunchGroupReason | undefined, path: string): string {
  switch (reason) {
    case 'paused':
      return `Auto-grouping is paused for ${path}.`
    case 'multiple_groups':
      return `Left ungrouped: ${path} has several groups.`
    case 'cross_directory':
      return `Left ungrouped: ${path} has a group spanning other directories.`
    case 'too_many_groups':
      return 'Left ungrouped: the group limit is reached.'
    default:
      return `Left ungrouped: ${path}.`
  }
}

// announceAutoGroup raises one automatic grouping outcome: an undo that
// dissolves a created group or removes the grouped session, without pausing
// the directory, since reverting one grouping is not an opt-out. A skipped
// outcome announces the rule that left it ungrouped instead, and a paused
// directory carries a resume that groups the session now. Launches call it
// with their response, adopted externals with the broadcast notice frame,
// since no launch response exists for a session swarm did not start.
export function announceAutoGroup(
  sessionId: string,
  workspace: string,
  group: LaunchGroup,
  home: string | undefined,
): void {
  const path = tildePath(workspace, home) // display form; api calls keep the raw path

  if (group.action === 'skipped') {
    notifyLaunchToast({
      text: skippedText(group.reason, path),
      action:
        group.reason === 'paused'
          ? {
              label: 'Resume',
              run: async () => {
                const reply = await settings.resumeAutoGroup(workspace, sessionId)
                if (reply.group !== undefined) {
                  announceAutoGroup(sessionId, workspace, reply.group, home)
                }
                return {}
              },
            }
          : undefined,
    })
    return
  }

  const count = `${group.members} session${group.members === 1 ? '' : 's'}`
  const created = group.action === 'created'
  const label =
    group.name !== undefined && group.name !== '' ? `the ${group.name} group` : 'a group'
  notifyLaunchToast({
    text: created
      ? `Created a group with ${count} from ${path}.`
      : `Added to ${label} with ${count} from ${path}.`,
    action: {
      label: 'Undo',
      run: async () => {
        if (created) {
          try {
            await groupsApi.dissolve(group.id, { pause: false })
          } catch (err) {
            if (!alreadyGone(err)) throw err
          }
          return { refresh: true }
        }
        await groupsApi.removeMember(sessionId, { pause: false })
        return { refresh: true }
      },
    },
  })
}

// reportLaunchGroup announces the outcome a launch response carried.
export function reportLaunchGroup(res: LaunchResult, home: string | undefined): void {
  if (res.group === undefined) return
  announceAutoGroup(res.sessionId, res.workspace, res.group, home)
}
