import { useEffect, useSyncExternalStore } from 'react'

import { models as modelsAPI, tools as toolsAPI } from '../api/endpoints'
import type { ModelState, ToolState } from '../api/types'

// The one model and tool option cache every launch surface reads. Module
// stores rather than provider state keep the launch panels, the job forms and
// the global settings pickers on one listing fetched once per page load.

interface OptionsCache<T> {
  rows: T[]
  loaded: boolean // a reply landed, so the pickers unlocked
}

// createOptionsStore caches one listing: one request at a time whatever the
// number of readers, a refused read leaves the defaults and unlocks anyway so
// a later reader retries.
function createOptionsStore<T>(load: () => Promise<T[] | null>) {
  let cache: OptionsCache<T> = { rows: [], loaded: false }
  let refresh: Promise<void> | null = null
  // a reply landing after a reset belongs to a dead test, the token drops it
  let generation = 0
  const listeners = new Set<() => void>()

  function emit(next: OptionsCache<T>): void {
    cache = next
    for (const listener of listeners) listener()
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  function snapshot(): OptionsCache<T> {
    return cache
  }

  function refreshOptions(): Promise<void> {
    if (refresh !== null) return refresh
    const gen = generation
    refresh = load()
      .then((rows) => {
        if (gen !== generation) return
        emit({ rows: rows ?? [], loaded: true })
      })
      .catch(() => {
        if (gen !== generation) return
        emit({ ...cache, loaded: true })
      })
      .finally(() => {
        if (gen !== generation) return
        refresh = null
      })
    return refresh
  }

  function useOptions(): OptionsCache<T> {
    useEffect(() => {
      void refreshOptions()
    }, [])
    return useSyncExternalStore(subscribe, snapshot, snapshot)
  }

  function resetForTest(): void {
    generation += 1
    refresh = null
    emit({ rows: [], loaded: false })
  }

  return { useOptions, resetForTest }
}

const modelStore = createOptionsStore<ModelState>(() => modelsAPI.options())
const toolStore = createOptionsStore<ToolState>(() => toolsAPI.options())

interface ModelOptions {
  models: ModelState[]
  loaded: boolean
}

interface ToolOptions {
  tools: ToolState[]
  loaded: boolean
}

// useModelOptions reads the shared model registry union, fetched once per
// page load. An older server may still answer null for an empty fleet.
export function useModelOptions(): ModelOptions {
  const { rows, loaded } = modelStore.useOptions()
  return { models: rows, loaded }
}

// useToolOptions reads the shared tool listing, fetched once per page load.
export function useToolOptions(): ToolOptions {
  const { rows, loaded } = toolStore.useOptions()
  return { tools: rows, loaded }
}

// resetFleetOptionsForTest returns both caches to their defaults between
// tests, dropping any in-flight read so a late reply cannot reach a new test.
export function resetFleetOptionsForTest(): void {
  modelStore.resetForTest()
  toolStore.resetForTest()
}
