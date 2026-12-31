import { useEffect, useSyncExternalStore } from 'react'

import { describeError } from '../api/errors'
import { settings } from '../api/endpoints'
import type { GlobalSettings, GlobalSettingsUpdate } from '../api/types'

// The one swarm-level settings cache every surface reads. A module store
// rather than a provider keeps the rail footer, the desktop settings dialog
// and the mobile settings screen on one value, so two controls for the same
// setting can never disagree.

// ModelField names a model-valued field of the settings document: the
// titling model swarm runs itself, and the two role models ajent sessions
// run (sub-agent children, the permission classifier).
export type ModelField = 'titleModel' | 'subagentModel' | 'classifierModel'

export interface SettingsState {
  autoGroup: boolean // the server default when the row is absent
  titleModel: string
  subagentModel: string // ajent's user-config subagent.model, empty for the session model
  classifierModel: string // ajent's user-config permissions.classifierModel
  loaded: boolean // a reply landed, so the controls unlocked
  loadError: string
  // roleModelsError says ajent's config could not be read, so the two role
  // pickers stand down while the titling model and grouping stay usable
  roleModelsError: string
  savingAutoGroup: boolean
  savingTitleModel: boolean
  savingSubagentModel: boolean
  savingClassifierModel: boolean
  autoGroupError: string
  titleModelError: string
  subagentModelError: string
  classifierModelError: string
}

// modelSlot is one model field's cache: its value, whether a reply sourced
// it, and its in-flight write.
interface ModelSlot {
  value: string
  known: boolean
  saving: boolean
  error: string
}

// The cache plus whether each value is server-sourced. A failed read leaves
// the defaults guesses, and a guess must never pass for a stored value.
interface CacheState {
  autoGroup: boolean
  autoGroupKnown: boolean
  savingAutoGroup: boolean
  autoGroupError: string
  models: Record<ModelField, ModelSlot>
  loaded: boolean
  loadError: string
  roleModelsError: string
}

const modelFields: readonly ModelField[] = ['titleModel', 'subagentModel', 'classifierModel']

// roleModelFields are the two role models, which share one read of ajent's
// config and so share one error.
const roleModelFields: readonly ModelField[] = ['subagentModel', 'classifierModel']

const emptySlot = (): ModelSlot => ({ value: '', known: false, saving: false, error: '' })

const initialCache: CacheState = {
  autoGroup: true,
  autoGroupKnown: false,
  savingAutoGroup: false,
  autoGroupError: '',
  models: { titleModel: emptySlot(), subagentModel: emptySlot(), classifierModel: emptySlot() },
  loaded: false,
  loadError: '',
  roleModelsError: '',
}

// The field a write reply settles.
type WrittenField = 'autoGroup' | ModelField

let cache: CacheState = initialCache
// the flattened public shape, rebuilt on every emit so getSnapshot answers
// one stable object between notifications
let view: SettingsState = flatten(initialCache)
// rises on write start and settle, drops any read issued inside a write's
// lifecycle so no reply lands over a confirmed value, saving flag or not.
// a refused write leaves it alone so a mid-attempt read still re-syncs.
let version = 0
let refresh: Promise<void> | null = null
// newest request per field wins, so one setting's save never blocks or
// settles another's
let autoGroupToken = 0
const modelTokens: Record<ModelField, number> = {
  titleModel: 0,
  subagentModel: 0,
  classifierModel: 0,
}

const listeners = new Set<() => void>()

function emit(next: CacheState) {
  cache = next
  view = flatten(next)
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function snapshot(): SettingsState {
  return view
}

// flatten projects the cache into the public shape.
function flatten(c: CacheState): SettingsState {
  const m = c.models
  return {
    autoGroup: c.autoGroup,
    titleModel: m.titleModel.value,
    subagentModel: m.subagentModel.value,
    classifierModel: m.classifierModel.value,
    loaded: c.loaded,
    loadError: c.loadError,
    roleModelsError: c.roleModelsError,
    savingAutoGroup: c.savingAutoGroup,
    savingTitleModel: m.titleModel.saving,
    savingSubagentModel: m.subagentModel.saving,
    savingClassifierModel: m.classifierModel.saving,
    autoGroupError: c.autoGroupError,
    titleModelError: m.titleModel.error,
    subagentModelError: m.subagentModel.error,
    classifierModelError: m.classifierModel.error,
  }
}

// foldReply merges one full settings document into the cache. A field with
// a write in flight keeps its optimistic value until that write's own reply
// settles it, and a read refreshes every free field. A write reply lands its
// own field plus any value still unknown, so an answered value never rolls
// back to the older snapshot the write raced. The load error stands until
// every value the document itself answers is server-sourced: a write after a
// failed read must not hide a value the read never loaded. The role models
// ride a separate read of ajent's config, so their failure is their own.
function foldReply(s: CacheState, res: GlobalSettings, written?: WrittenField): CacheState {
  const next: CacheState = {
    ...s,
    loaded: true,
    models: { ...s.models },
    roleModelsError: res.roleModelsError ?? '',
  }
  const read = written === undefined
  if (!s.savingAutoGroup && (read || written === 'autoGroup' || !s.autoGroupKnown)) {
    next.autoGroup = res.autoGroup !== false
    next.autoGroupKnown = true
  }
  for (const field of modelFields) {
    const slot = s.models[field]
    // a config the server could not read answers nothing, so the guess stays
    // a guess rather than passing for the stored value
    const answered = next.roleModelsError === '' || !roleModelFields.includes(field)
    if (!slot.saving && answered && (read || written === field || !slot.known)) {
      next.models[field] = { ...slot, value: res[field] ?? '', known: true }
    }
  }
  if (next.autoGroupKnown && next.models.titleModel.known) next.loadError = ''
  return next
}

// withSlot returns the cache with one model slot replaced.
function withSlot(s: CacheState, field: ModelField, slot: ModelSlot): CacheState {
  return { ...s, models: { ...s.models, [field]: slot } }
}

// refreshSettings re-reads the settings, dropping a reply that raced a write.
function refreshSettings(): Promise<void> {
  if (refresh !== null) return refresh
  const seen = version
  refresh = settings
    .get()
    .then((res) => {
      if (seen !== version) return
      emit(foldReply(cache, res))
    })
    .catch((err: unknown) => {
      if (seen !== version) return
      emit({
        ...cache,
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
  if (cache.savingAutoGroup) return
  const previous = cache.autoGroup
  const mine = ++autoGroupToken
  version++
  emit({ ...cache, autoGroup: on, savingAutoGroup: true, autoGroupError: '' })
  try {
    const res = await settings.set({ autoGroup: on })
    if (mine !== autoGroupToken) return
    // the reply carries the whole document: our saving flag drops first so
    // our own field adopts it
    version++
    emit(foldReply({ ...cache, savingAutoGroup: false }, res, 'autoGroup'))
  } catch (err) {
    if (mine !== autoGroupToken) return
    emit({
      ...cache,
      autoGroup: previous,
      savingAutoGroup: false,
      autoGroupError: describeError(err, 'Saving the grouping switch failed.'),
    })
  }
}

// writeModel writes one model field through with the same optimistic
// rollback, newest request per field wins.
async function writeModel(field: ModelField, model: string, fallback: string): Promise<void> {
  const slot = cache.models[field]
  if (slot.saving) return
  const mine = ++modelTokens[field]
  version++
  emit(withSlot(cache, field, { ...slot, value: model, saving: true, error: '' }))
  try {
    const res = await settings.set(modelBody(field, model))
    if (mine !== modelTokens[field]) return
    version++
    emit(foldReply(withSlot(cache, field, { ...cache.models[field], saving: false }), res, field))
  } catch (err) {
    if (mine !== modelTokens[field]) return
    emit(
      withSlot(cache, field, {
        ...cache.models[field],
        value: slot.value,
        saving: false,
        error: describeError(err, fallback),
      }),
    )
  }
}

// modelBody builds the one-field PUT body for a model field.
function modelBody(field: ModelField, model: string): GlobalSettingsUpdate {
  switch (field) {
    case 'titleModel':
      return { titleModel: model }
    case 'subagentModel':
      return { subagentModel: model }
    case 'classifierModel':
      return { classifierModel: model }
  }
}

// setTitleModel writes the titling model through.
export function setTitleModel(model: string): Promise<void> {
  return writeModel('titleModel', model, 'Saving the titling model failed.')
}

// setSubagentModel writes ajent's user-layer sub-agent model through, empty
// removes the key so sub-agents follow the session model.
export function setSubagentModel(model: string): Promise<void> {
  return writeModel('subagentModel', model, 'Saving the sub-agent model failed.')
}

// setClassifierModel writes ajent's user-layer permission classifier model
// through, empty removes the key so the classifier follows the session model.
export function setClassifierModel(model: string): Promise<void> {
  return writeModel('classifierModel', model, 'Saving the classifier model failed.')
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
  for (const field of modelFields) modelTokens[field]++
  refresh = null
  emit(initialCache)
}
