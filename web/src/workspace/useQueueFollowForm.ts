import { useState } from 'react'

import { ApiError } from '../api/client'
import { describeError, launchPendingCopy } from '../api/errors'
import { fleet, sessions as sessionAPI } from '../api/endpoints'
import { childEnded } from '../api/types'
import { useLaunchFacts } from '../hooks/useLaunchFacts'
import { useSessionNamer } from '../session/useSessionLabel'
import { useSwarm } from '../providers/swarm'
import { useWorkspace } from '../providers/workspace'
import type { Chain, ModelState } from '../api/types'
import type { QueueDraft } from '../providers/workspace'

// The one follow-up form model behind both shells: the desktop modal and the
// mobile pushed screen render the same fields and submit path, so chaining a
// new session behind a running one never drifts between surfaces.

// attachPacing drives chainAfterLaunch's re-ask cadence while the fresh
// child attaches; tests shrink it to skip the real 100ms gaps.
export const attachPacing = { retryMs: 100, retries: 20 }

// chainAfterLaunch posts the chain create, re-asking briefly while the just
// launched child is still joining the fleet's route table. Every other
// refusal surfaces immediately.
async function chainAfterLaunch(
  parentId: string,
  childId: string,
  prompts: { finalPrompt: string; childPrompt: string; command?: string; stopParent?: boolean },
): Promise<Chain> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await sessionAPI.chain(parentId, { childId, ...prompts })
    } catch (err) {
      const fresh = err instanceof ApiError && err.code === 'session_not_found'
      if (!fresh || attempt >= attachPacing.retries) throw err
      await new Promise((resolve) => setTimeout(resolve, attachPacing.retryMs))
    }
  }
}

export interface QueueFollowForm {
  parentId: string
  parentName: string
  // stored as the child's display title at submit, empty names it from the
  // start prompt through the one-shot labeler
  name: string
  setName: (v: string) => void
  finalPrompt: string
  setFinalPrompt: (v: string) => void
  startPrompt: string
  setStartPrompt: (v: string) => void
  command: string
  setCommand: (v: string) => void
  stopParent: boolean
  setStopParent: (v: boolean) => void
  // launch facts for the follow-up session, the shared launch form fields
  workspaceChoice: string
  setWorkspaceChoice: (choice: string) => void
  customWorkspace: string
  setCustomWorkspace: (path: string) => void
  // the effective working directory the follow-up will launch under, the
  // chosen known path or the typed custom one
  workspace: string
  workspaceOptions: string[]
  models: ModelState[]
  model: string
  setModel: (key: string) => void
  dirty: boolean
  saving: boolean
  // a still-starting child exists unbound, so a resubmit would only launch another
  pending: boolean
  error: string
  submit: () => Promise<void>
}

// useQueueFollowForm drives one follow-up draft: the optional final prompt
// runs on the parent, the required start prompt rides the new session's
// handoff line, and the optional command folds its output ahead of that line.
// The stop-parent option ends the parent once the child line lands. Submit
// launches the session into the picked workspace, then chains it behind the
// parent. onDone fires after both calls land.
export function useQueueFollowForm(draft: QueueDraft | null, onDone: () => void): QueueFollowForm {
  const { sessions, refreshSessions, refreshAttention } = useSwarm()
  const { rememberChain } = useWorkspace()
  const nameFor = useSessionNamer()
  const facts = useLaunchFacts()

  const [name, setName] = useState('')
  const [finalPrompt, setFinalPrompt] = useState('')
  const [startPrompt, setStartPrompt] = useState('')
  const [command, setCommand] = useState('')
  const [stopParent, setStopParent] = useState(false)
  const [workspaceChoice, setWorkspaceChoice] = useState('')
  const [customWorkspace, setCustomWorkspace] = useState('')
  const [model, setModel] = useState('')
  const [initialWorkspace, setInitialWorkspace] = useState('')
  const [saving, setSaving] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  // seen starts null so a first draft already riding the mount prefills too
  const [seenDraft, setSeenDraft] = useState<QueueDraft | null>(null)

  // fields reset per draft through the render-time prop-change pattern: a
  // shell stays mounted while sessions swap beneath it
  if (draft !== seenDraft) {
    setSeenDraft(draft)
    if (draft !== null) {
      setName('')
      setFinalPrompt('')
      setStartPrompt('')
      setCommand('')
      setStopParent(false)
      setModel('')
      // the follow-up continues in the parent's directory by default
      const parent = sessions.find((s) => s.sessionId === draft.parentId)
      const parentWorkspace = parent?.workspace ?? ''
      setWorkspaceChoice('')
      setCustomWorkspace(parentWorkspace)
      setInitialWorkspace(parentWorkspace)
    }
    setError('')
    setPending(false)
  }

  const parentName = draft === null ? '' : nameFor(draft.parentId)
  const workspace = workspaceChoice === '' ? customWorkspace : workspaceChoice
  const trimmedStart = startPrompt.trim()
  const trimmedCommand = command.trim()

  const submit = async () => {
    if (draft === null || saving || pending) return
    if (trimmedStart === '') {
      setError('Write the start prompt the follow-up session begins with.')
      return
    }
    const ws = workspace.trim()
    if (ws === '') {
      setError('Pick the working directory the follow-up session starts under.')
      return
    }
    // refuse the obvious loss early: a parent the roster shows ended cannot
    // hand off, and the child would launch into an orphaned wait otherwise
    const parent = sessions.find((s) => s.sessionId === draft.parentId)
    if (parent !== undefined && childEnded(parent.state)) {
      setError(`${parentName} is no longer running, it cannot hand off.`)
      return
    }
    setSaving(true)
    setError('')
    let launched: string | undefined
    try {
      const res = await fleet.launch({
        mode: 'new',
        workspace: ws,
        model: model.trim() === '' ? undefined : model,
        // the chain link groups the child, a directory group here would only
        // exist for the moment before the link moves it
        autoGroup: false,
      })
      // a still-starting child carries no session id, so no title or chain
      // can land on it: it keeps running and joins the roster on bind
      if (res.pending) {
        setPending(true)
        setError(
          `${launchPendingCopy} No chain was created. Find it in the roster to chain or stop it.`,
        )
        return
      }
      launched = res.sessionId
      // the stored title wins over the auto-namer, so a name typed here labels
      // the idle child from the moment it joins the roster
      const trimmedName = name.trim()
      if (trimmedName !== '') {
        await sessionAPI.setTitle(res.sessionId, trimmedName)
      }
      const chain = await chainAfterLaunch(draft.parentId, res.sessionId, {
        finalPrompt: finalPrompt.trim(),
        childPrompt: trimmedStart,
        command: trimmedCommand === '' ? undefined : trimmedCommand,
        stopParent: stopParent || undefined,
      })
      rememberChain(chain)
      onDone()
      void refreshSessions()
      void refreshAttention()
    } catch (err) {
      // a launched child with no chain is an orphaned idle session, so a
      // failed follow-up stops the session it just created
      let stopped = true
      if (launched !== undefined) {
        try {
          await sessionAPI.stop(launched)
        } catch {
          stopped = false
        }
      }
      const detail = describeError(err, 'Chaining the follow-up session failed.')
      setError(
        launched !== undefined && stopped
          ? `${detail} The new session was stopped.`
          : launched !== undefined
            ? `${detail} Stopping the new session failed, stop it from the roster.`
            : detail,
      )
    } finally {
      setSaving(false)
    }
  }

  return {
    parentId: draft?.parentId ?? '',
    parentName,
    name,
    setName,
    finalPrompt,
    setFinalPrompt,
    startPrompt,
    setStartPrompt,
    command,
    setCommand,
    stopParent,
    setStopParent,
    workspaceChoice,
    setWorkspaceChoice,
    customWorkspace,
    setCustomWorkspace,
    workspace,
    workspaceOptions: facts.workspaceOptions,
    models: facts.models,
    model,
    setModel,
    dirty:
      name !== '' ||
      finalPrompt !== '' ||
      startPrompt !== '' ||
      command !== '' ||
      stopParent ||
      workspaceChoice !== '' ||
      customWorkspace.trim() !== initialWorkspace ||
      model !== '',
    saving,
    pending,
    error,
    submit,
  }
}
