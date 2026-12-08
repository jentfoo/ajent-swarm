import { useEffect, useSyncExternalStore } from 'react'

import { describeError } from '../api/errors'
import { settings } from '../api/endpoints'

// The one swarm-level settings cache every surface reads. A module store
// rather than a provider keeps the rail footer, the desktop settings dialog
// and the mobile settings screen on one value, so two toggles for the same
// setting can never disagree.

export interface SettingsState {
  autoGroup: boolean // the server default when the row is absent
  titleModel: string
  loaded: boolean // the first read landed, so the defaults are not a guess
  loadError: string
  savingAutoGroup: boolean
  savingTitleModel: boolean
  autoGroupError: string
  titleModelError: string
}

const initialState: SettingsState = {
  autoGroup: true,
  titleModel: '',
  loaded: false,
  loadError: '',
  savingAutoGroup: false,
  savingTitleModel: false,
  autoGroupError: '',
  titleModelError: '',
}

let state = initialState
let version = 0 // bumped by every write start, drops in-flight reads that would clobber it
let refresh: Promise<void> | null = null
// newest request per field wins, so one setting's save never blocks or
// settles another's
let autoGroupToken = 0
let titleModelToken = 0

const listeners = new Set<() => void>()

function emit(next: SettingsState) {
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

// refreshSettings re-reads the settings, dropping a reply that raced a write.
function refreshSettings(): Promise<void> {
  if (refresh !== null) return refresh
  const seen = version
  refresh = settings
    .get()
    .then((res) => {
      if (seen !== version) return
      emit({
        ...state,
        // an in-flight write owns its field: the read started before it
        autoGroup: state.savingAutoGroup ? state.autoGroup : res.autoGroup !== false,
        titleModel: state.savingTitleModel ? state.titleModel : (res.titleModel ?? ''),
        loaded: true,
        loadError: '',
      })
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
  emit({ ...state, autoGroup: on, savingAutoGroup: true, autoGroupError: '', loadError: '' })
  try {
    const res = await settings.set({ autoGroup: on })
    if (mine !== autoGroupToken) return
    // the reply echoes both settings; applying only our own keeps a
    // concurrent write of the other from being clobbered by an older read
    emit({
      ...state,
      autoGroup: res.autoGroup !== false,
      loaded: true,
      loadError: '',
      savingAutoGroup: false,
    })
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
  emit({ ...state, titleModel: model, savingTitleModel: true, titleModelError: '', loadError: '' })
  try {
    const res = await settings.set({ titleModel: model })
    if (mine !== titleModelToken) return
    emit({
      ...state,
      titleModel: res.titleModel ?? '',
      loaded: true,
      loadError: '',
      savingTitleModel: false,
    })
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
