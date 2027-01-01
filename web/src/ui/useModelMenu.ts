import { useCallback, useState } from 'react'

import { describeError } from '../api/errors'
import { useToastFn } from '../ui/toastContext'
import { sessions as sessionAPI } from '../api/endpoints'
import type { ModelState } from '../api/types'
import { useInFlight } from '../hooks/primitives/useInFlight'

interface ModelMenuController {
  open: boolean
  busy: boolean
  models: ModelState[] // the listing for this session; empty until one lands
  active: string // the listing's active key; '' until one lands
  // the open menu's filter text, shared by its header input and its rows and
  // blanked on every open
  query: string
  setQuery: (query: string) => void
  // toggle closes an open menu, or fetches the registry once and opens after
  // it lands, one fetch per open, never on dependency drift
  toggle: () => Promise<void>
  close: () => void
  // pick switches through model.set, the menu closes only on success
  pick: (key: string) => Promise<void>
}

// useModelMenu owns the model registry control both chat headers render: one
// models.get fetch per open, model.set picks, and the busy state around both.
// Failures surface through onToast and leave the menu closed. The filter query
// lives here too, so the header input and the item body read one value and a
// reopen always starts blank. Consumers render the body through
// ui/ModelMenuItems, hosts key on sessionId, so a swap remounts and resets
// every piece of this state.
export function useModelMenu(sessionId: string, fallbackKey: string): ModelMenuController {
  const onToast = useToastFn()
  const [open, setOpen] = useState(false)
  const flight = useInFlight()
  const [listing, setListing] = useState<{ models: ModelState[]; active: string } | null>(null)
  const [query, setQuery] = useState('')

  const toggle = useCallback(async () => {
    if (open) {
      setOpen(false)
      return
    }
    if (!flight.enter()) return
    setQuery('') // a fresh visit never opens narrowed by the last one
    try {
      const res = await sessionAPI.models(sessionId)
      setListing({ models: res.models ?? [], active: res.active || fallbackKey })
      setOpen(true)
    } catch (err) {
      onToast(describeError(err, 'Model listing failed.'), 'error')
    } finally {
      flight.leave()
    }
  }, [open, sessionId, fallbackKey, onToast, flight])

  const close = useCallback(() => setOpen(false), [])

  const pick = useCallback(
    async (key: string) => {
      if (!flight.enter()) return
      try {
        await sessionAPI.setModel(sessionId, key)
        setOpen(false)
        // the switch may queue behind a running turn, status.model announces it
      } catch (err) {
        onToast(describeError(err, 'Model change refused.'), 'error')
      } finally {
        flight.leave()
      }
    },
    [sessionId, onToast, flight],
  )

  return {
    open,
    busy: flight.busy,
    models: listing?.models ?? [],
    active: listing?.active ?? '',
    query,
    setQuery,
    toggle,
    close,
    pick,
  }
}
