import { useCallback, useState } from 'react'

import { useLatest } from '../hooks/primitives/useLatest'
import { HistoryShield } from './useOverlayBack'

interface DiscardGuard {
  // requestClose is every exit affordance's single entry point: while dirty
  // holds it asks first instead of discarding typed content silently
  requestClose: () => void
  // the confirm question is up, the shell renders its ask-first layer
  confirming: boolean
  // answers the confirm: dismissing the question leaves the layer guarded
  keepEditing: () => void
  // settles the confirm into the real close the viewer asked for
  discard: () => void
  // the epoch-keyed HistoryShield element, null when no back layer is wanted
  historyShield: React.ReactNode
}

// useDiscardGuard owns the close-guard state every dialog shell shares: the
// confirm question, the back shield's remount epoch and the stable requestClose
// the window listeners read. `alwaysBack` mounts the history shield even for a
// clean dialog, so platform back closes it instead of leaving the page. The
// confirm modal's JSX stays with each shell: this module cannot import
// ModalShell, which mounts the guard itself.
export function useDiscardGuard(
  onClose: () => void,
  dirty: boolean | undefined,
  opts?: { alwaysBack?: boolean },
): DiscardGuard {
  const [confirming, setConfirming] = useState(false)
  // remount key for the shield: a back-initiated request lands off the dialog's
  // own entry, so remounting re-anchors one beneath the current position and
  // later backs keep hitting the guard instead of leaving the page behind it
  const [shieldEpoch, setShieldEpoch] = useState(0)

  // latest onClose and dirty, so the stable requestClose reads current state
  // through the refs
  const closeRef = useLatest(onClose)
  const dirtyRef = useLatest(dirty === true)

  const requestClose = useCallback(() => {
    if (!dirtyRef.current) {
      closeRef.current()
      return
    }
    setConfirming(true)
  }, [closeRef, dirtyRef])

  // backRequested answers platform back, which has already stepped off the
  // dialog's own entry. Only it re-anchors the shield: affordances that did
  // not move history must leave their entry current, or every request would
  // strand a dead entry behind the remount and grow the back stack.
  const backRequested = useCallback(() => {
    setShieldEpoch((epoch) => epoch + 1)
    requestClose()
  }, [requestClose])

  // keepEditing answers the confirm: the dialog's shield sits directly beneath
  // the confirm's own, so dismissing the question leaves this dialog guarded.
  const keepEditing = useCallback(() => setConfirming(false), [])

  // discard settles the confirm into the real close the viewer asked for.
  const discard = useCallback(() => {
    setConfirming(false)
    closeRef.current()
  }, [closeRef])

  const wantsBack = opts?.alwaysBack === true || dirty !== undefined

  return {
    requestClose,
    confirming,
    keepEditing,
    discard,
    historyShield: wantsBack ? <HistoryShield key={shieldEpoch} onClose={backRequested} /> : null,
  }
}
