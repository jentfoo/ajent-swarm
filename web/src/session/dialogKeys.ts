import { useEffect, useRef } from 'react'

import { useLatest } from '../hooks/primitives/useLatest'
import { useGlobalKey } from '../ui/useGlobalKey'

// Live digit claims, newest last. Only the topmost claim answers, mirroring
// ModalShell's open shell stack, so a second focused dock can never
// double-answer one press.
const claims: symbol[] = []

// Head-card option keys answer 1..answerDigitCount by visible position
// DialogDock's head card names each option with this same range.
export const answerDigitCount = 9
const digitKey = new RegExp(`^[1-${answerDigitCount}]$`)

// dialogDigitsClaimed reports whether a focused pane's head dialog answers
// digit keys right now, workspace digit jumps stand down while one does.
export function dialogDigitsClaimed(): boolean {
  return claims.length > 0
}

// useDialogAnswerKeys binds digits 1..9 to `answer` while `enabled`: the
// focused pane's head options card answers by position, one digit per option,
// the vocabulary the rail and pane strips already use for jumps. A caret in an
// input keeps its digits, an open overlay layer keeps its keys, and a press
// another listener already claimed is left alone.
export function useDialogAnswerKeys(enabled: boolean, answer: (position: number) => void): void {
  // latest answer, so the listener below never resubscribes
  const answerRef = useLatest(answer)
  // this dock's claim in the topmost-wins stack, live while enabled
  const claimRef = useRef<symbol | null>(null)
  useEffect(() => {
    if (!enabled) return
    const claim = Symbol()
    claims.push(claim)
    claimRef.current = claim
    return () => {
      const at = claims.indexOf(claim)
      if (at >= 0) claims.splice(at, 1)
      claimRef.current = null
    }
  }, [enabled])

  useGlobalKey({
    match: (ev) => digitKey.test(ev.key),
    // only the topmost claim answers, mirroring ModalShell's open shell stack
    when: () => claimRef.current !== null && claims[claims.length - 1] === claimRef.current,
    onFire: (ev) => answerRef.current(Number(ev.key)),
  })
}
