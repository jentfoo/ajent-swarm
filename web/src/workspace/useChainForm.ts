import { useState } from 'react'

import { describeError } from '../api/errors'
import { chainsApi, sessions as sessionAPI } from '../api/endpoints'
import type { Chain } from '../api/types'
import { useSessionNamer } from '../session/useSessionLabel'
import { useSwarm } from '../providers/swarm'
import { useWorkspace } from '../providers/workspace'
import type { ChainDraft } from '../providers/workspace'

// The one chain form model behind both shells: the desktop modal and the
// mobile pushed screen render the same fields and submit path, so validation
// can never drift between surfaces.

// defaultChildPrompt is the continuation line an empty prompt resolves to.
// It rides the submit verbatim, never a silent substitution.
export function defaultChildPrompt(parentName: string): string {
  return `Continue from where ${parentName} left off.`
}

export interface ChainForm {
  parentId: string
  childId: string
  parentName: string
  childName: string
  editing: boolean
  finalRunning: boolean
  finalPrompt: string
  setFinalPrompt: (v: string) => void
  childPrompt: string
  setChildPrompt: (v: string) => void
  command: string
  setCommand: (v: string) => void
  stopParent: boolean
  setStopParent: (v: boolean) => void
  dirty: boolean
  saving: boolean
  error: string
  effectivePrompt: string
  submit: () => Promise<void>
}

// useChainForm drives one chain draft: fields reset per draft, and submit
// sends the effective prompt (the typed one, else the visible default line)
// beside the optional pre-delivery command. onDone fires after a successful
// create or edit.
export function useChainForm(draft: ChainDraft | null, onDone: () => void): ChainForm {
  const { rememberChain } = useWorkspace()
  const { refreshAttention, refreshSessions } = useSwarm()
  const nameFor = useSessionNamer()

  const editing = draft?.chain
  const finalRunning = editing?.state === 'final'
  const [finalPrompt, setFinalPrompt] = useState('')
  const [childPrompt, setChildPrompt] = useState('')
  const [command, setCommand] = useState('')
  const [stopParent, setStopParent] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  // seen starts null so a first draft already riding the mount prefills too
  const [seenDraft, setSeenDraft] = useState<ChainDraft | null>(null)

  // fields reset per draft through the render-time prop-change pattern: a
  // shell stays mounted while sessions swap beneath it
  if (draft !== seenDraft) {
    setSeenDraft(draft)
    if (draft !== null) {
      setFinalPrompt(draft.chain?.finalPrompt ?? '')
      setChildPrompt(draft.chain?.childPrompt ?? '')
      setCommand(draft.chain?.command ?? '')
      setStopParent(draft.chain?.stopParent ?? false)
    }
    setError('')
  }

  const parentName = draft === null ? '' : nameFor(draft.parentId)
  const childName = draft === null ? '' : nameFor(draft.childId)
  const trimmedChild = childPrompt.trim()
  const trimmedCommand = command.trim()
  const effectivePrompt =
    trimmedChild === '' && draft !== null ? defaultChildPrompt(parentName) : trimmedChild

  const submit = async () => {
    if (draft === null || saving) return
    setSaving(true)
    setError('')
    try {
      // a running final prompt is immutable, its recorded value rides the edit
      const nextFinal = finalRunning ? (editing?.finalPrompt ?? '') : finalPrompt.trim()
      let chain: Chain
      if (editing !== undefined) {
        chain = await chainsApi.update(editing.id, {
          finalPrompt: nextFinal,
          childPrompt: effectivePrompt,
          command: trimmedCommand === '' ? undefined : trimmedCommand,
          stopParent: stopParent || undefined,
        })
      } else {
        chain = await sessionAPI.chain(draft.parentId, {
          childId: draft.childId,
          finalPrompt: nextFinal,
          childPrompt: effectivePrompt,
          command: trimmedCommand === '' ? undefined : trimmedCommand,
          stopParent: stopParent || undefined,
        })
      }
      rememberChain(chain)
      onDone()
      void refreshAttention()
      // the picker reads chain folds off the listing, refresh it at once
      void refreshSessions()
    } catch (err) {
      setError(describeError(err, 'Chaining the sessions failed.'))
    } finally {
      setSaving(false)
    }
  }

  return {
    parentId: draft?.parentId ?? '',
    childId: draft?.childId ?? '',
    parentName,
    childName,
    editing: editing !== undefined,
    finalRunning,
    finalPrompt,
    setFinalPrompt,
    childPrompt,
    setChildPrompt,
    command,
    setCommand,
    stopParent,
    setStopParent,
    dirty:
      (!finalRunning && finalPrompt !== (editing?.finalPrompt ?? '')) ||
      childPrompt !== (editing?.childPrompt ?? '') ||
      command !== (editing?.command ?? '') ||
      stopParent !== (editing?.stopParent ?? false),
    saving,
    error,
    effectivePrompt,
    submit,
  }
}
