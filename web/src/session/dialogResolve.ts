import { useCallback, useState } from 'react'

import { ApiError } from '../api/client'
import { describeError } from '../api/errors'
import { sessions } from '../api/endpoints'
import type { ResolveAnswer } from '../api/types'
import type { ApplierAction } from '../state/eventApplier'

// DialogAnswer is one answer body without its dialog id, the resolve hook owns
// that, so callers never repeat it per control.
type DialogAnswer = Omit<ResolveAnswer, 'dialogId'>

// DialogAnswerOutcome reports one resolve post's end: true covers an answer
// that landed or was settled benignly, false a refusal that left the dialog
// standing, so attention settles and ownership releases ride facts only.
export type DialogAnswerOutcome = (dialogId: number, landed: boolean) => void

interface DialogResolve {
  busy: boolean
  error: string
  // resolve posts one answer for this dialog, a busy card answers nothing;
  // true when the answer lands or settled benignly, false on a refusal so a
  // caller can keep its draft
  resolve: (body: DialogAnswer) => Promise<boolean>
}

// useDialogResolve is one dialog card's answer state, shared by every dock:
// busy while a resolve is in flight, the refusal message on failure, and the
// settled-tolerant post itself. onAnsweredLocally fires at submission, ahead
// of the post's response and the stream's settled frame, so an own answer
// never reads as answered elsewhere. onAnswerOutcome fires on the response:
// a landed or settled-benign answer hardens the claim and may settle
// attention, a refusal reports false so the optimistic claim releases and the
// card stands for another try.
export function useDialogResolve(
  sessionId: string,
  dialogId: number,
  onAnsweredLocally: (dialogId: number) => void,
  onAnswerOutcome: DialogAnswerOutcome,
): DialogResolve {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const resolve = useCallback(
    async (body: DialogAnswer): Promise<boolean> => {
      if (busy) return false
      setBusy(true)
      setError('')
      // ownership rides the submit, not the response: the settled frame takes
      // the stream and can land first
      onAnsweredLocally(dialogId)
      let landed: boolean
      try {
        await sessions.resolve(sessionId, { ...body, dialogId })
        landed = true
      } catch (err) {
        // settled is benign: another surface's answer already won
        landed = err instanceof ApiError && err.code === 'settled'
        if (!landed) setError(describeError(err, 'Resolve failed.'))
      } finally {
        setBusy(false)
      }
      // the outcome rides the response, never the submit: a refusal must
      // release the claim it optimistically took above
      onAnswerOutcome(dialogId, landed)
      return landed
    },
    [busy, sessionId, dialogId, onAnsweredLocally, onAnswerOutcome],
  )

  return { busy, error, resolve }
}

// DialogAnswerProps are the dock answer callbacks a session surface binds.
export interface DialogAnswerProps {
  onAnsweredLocally: (dialogId: number) => void
  onAnswerOutcome: DialogAnswerOutcome
}

// dialogAnswerProps builds them for one session. The optimistic claim rides
// the submit, ahead of the response and the stream's settled frame, so an own
// answer never reads as answered elsewhere. Attention settles on the response
// instead: a refused resolve leaves the row raised and releases the claim, so
// a later outcome elsewhere still paints.
export function dialogAnswerProps(
  sessionId: string,
  pid: number | undefined,
  dispatch: (action: ApplierAction) => void,
  acknowledgeDialog: (sessionId: string, dialogId: number, pid?: number) => void,
): DialogAnswerProps {
  return {
    onAnsweredLocally: (dialogId) => dispatch({ type: 'dialogAnswered', dialogId }),
    onAnswerOutcome: (dialogId, landed) => {
      if (landed) acknowledgeDialog(sessionId, dialogId, pid)
      else dispatch({ type: 'dialogAnswerRefused', dialogId })
    },
  }
}
