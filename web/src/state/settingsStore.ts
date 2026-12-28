import { useEffect, useSyncExternalStore } from 'react'

import { describeError } from '../api/errors'
import { settings } from '../api/endpoints'
import type { GlobalSettings } from '../api/types'

// The one swarm-level settings cache every surface reads. A module store
// rather than a provider keeps the rail footer, the desktop settings dialog
// and the mobile settings screen on one value, so two toggles for the same
// setting can never disagree.

export interface SettingsState {
  autoGroup: boolean // the server default when the row is absent
  titleModel: string
  loaded: boolean // a reply landed, so the controls unlocked
  loadError: string
  savingAutoGroup: boolean
  savingTitleModel: boolean
  autoGroupError: string
  titleModelError: string
}

// The cache plus whether each value is server-sourced. A failed read leaves
// the defaults guesses, and a guess must never pass for a stored value.
interface CacheState extends SettingsState {
  autoGroupKnown: boolean
  titleModelKnown: boolean
}

const initialState: CacheState = {
  autoGroup: true,
  titleModel: '',
  autoGroupKnown: false,
  titleModelKnown: false,
  loaded: false,
  loadError: '',
  savingAutoGroup: false,
  savingTitleModel: false,
  autoGroupError: '',
  titleModelError: '',
}

let state: CacheState = initialState
// rises on write start and settle, drops any read issued inside a write's
// lifecycle so no reply lands over a confirmed value, saving flag or not.
// a refused write leaves it alone so a mid-attempt read still re-syncs.
let version = 0
let refresh: Promise<void> | null = null
// newest request per field wins, so one setting's save never blocks or
// settles another's
let autoGroupToken = 0
let titleModelToken = 0

const listeners = new Set<() => void>()

function emit(next: CacheState) {
  state = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function snapshot() {
  return state
}

// The field a write reply settles.
type WrittenField = 'autoGroup' | 'titleModel'

// foldReply merges one full settings document into the cache. A field with a
// write in flight keeps its optimistic value, that write's own reply settles
// it. A read refreshes every free field. A write reply lands its own field
// plus any value still unknown, one already answered keeps its value rather
// than rolling back to the older snapshot the write raced. The load error
// stands until every value is server-sourced, so a write after a failed read
// cannot hide a value it never loaded.
function foldReply(s: CacheState, res: GlobalSettings, written?: WrittenField): CacheState {
  const next: CacheState = { ...s, loaded: true }
  const read = written === undefined
  if (!s.savingAutoGroup && (read || written === 'autoGroup' || !s.autoGroupKnown)) {
    next.autoGroup = res.autoGroup !== false
    next.autoGroupKnown = true
  }
  if (!s.savingTitleModel && (read || written === 'titleModel' || !s.titleModelKnown)) {
    next.titleModel = res.titleModel ?? ''
    next.titleModelKnown = true
  }
  // every value answered, an earlier read failure no longer hides anything
  if (next.autoGroupKnown && next.titleModelKnown) next.loadError = ''
  return next
}

// refreshSettings re-reads the settings, dropping a reply that raced a write.
function refreshSettings(): Promise<void> {
  if (refresh !== null) return refresh
  const seen = version
  refresh = settings
    .get()
    .then((res) => {
      if (seen !== version) return
      emit(foldReply(state, res))
    })
    .catch((err: unknown) => {
      if (seen !== version) return
      emit({
        ...state,
        loaded: true,
        loadError: describeError(err, 'Reading the settings failed.'),
      })
    })
    .finally(() => {
      refresh = null
    })
  return refresh
}

// setAutoGroup flips the launch grouping switch optimistically, then writes
// it through and rolls back on a refusal.
export async function setAutoGroup(on: boolean): Promise<void> {
  if (state.savingAutoGroup) return
  const previous = state.autoGroup
  const mine = ++autoGroupToken
  version++
  emit({ ...state, autoGroup: on, savingAutoGroup: true, autoGroupError: '' })
  try {
    const res = await settings.set({ autoGroup: on })
    if (mine !== autoGroupToken) return
    // the reply carries the whole document: our saving flag drops first so
    // our own field adopts it
    version++
    emit(foldReply({ ...state, savingAutoGroup: false }, res, 'autoGroup'))
  } catch (err) {
    if (mine !== autoGroupToken) return
    emit({
      ...state,
      autoGroup: previous,
      savingAutoGroup: false,
      autoGroupError: describeError(err, 'Saving the grouping switch failed.'),
    })
  }
}

// setTitleModel writes the titling model through with the same optimistic
// rollback.
export async function setTitleModel(model: string): Promise<void> {
  if (state.savingTitleModel) return
  const previous = state.titleModel
  const mine = ++titleModelToken
  version++
  emit({ ...state, titleModel: model, savingTitleModel: true, titleModelError: '' })
  try {
    const res = await settings.set({ titleModel: model })
    if (mine !== titleModelToken) return
    version++
    emit(foldReply({ ...state, savingTitleModel: false }, res, 'titleModel'))
  } catch (err) {
    if (mine !== titleModelToken) return
    emit({
      ...state,
      titleModel: previous,
      savingTitleModel: false,
      titleModelError: describeError(err, 'Saving the titling model failed.'),
    })
  }
}

// useSettings reads the shared cache and refreshes it on mount, so a settings
// dialog opened later still sees the latest stored value.
export function useSettings(): SettingsState {
  useEffect(() => {
    void refreshSettings()
  }, [])
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

// resetSettingsForTest returns the cache to its defaults between tests,
// orphaning any in-flight write so a late reply cannot reach a new test.
export function resetSettingsForTest(): void {
  version++
  autoGroupToken++
  titleModelToken++
  refresh = null
  emit(initialState)
}
