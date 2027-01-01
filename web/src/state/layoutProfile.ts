// The layout profile: which workspace mode the browser is in plus each mode's
// own state, persisted per browser in localStorage. Switching modes preserves
// each one's layout independently, corrupt storage reads as the default. A
// module store rather than provider state keeps every surface on the page on
// one arrangement, however many of them render at once.
import { useSyncExternalStore } from 'react'

import { readStored, writeStored } from '../lib/storage'

import { parseTree } from './tileTree'
import type { TileNode } from './tileTree'

export type WorkspaceMode = 'focused' | 'tile'

interface FocusedLayout {
  selectedSessionId?: string
  pinnedSessionIds: string[] // focus-rail pins in pin order, per browser
}

export interface TileLayout {
  tree: TileNode | null
  focusedPaneId?: string
}

interface LayoutProfile {
  mode: WorkspaceMode
  focused: FocusedLayout
  tile: TileLayout
}

const storageKey = 'swarm.workspace.v1'

// persistence settles this long after the last change, so bursts of commits
// (divider drags, focus following pointerdown) write once instead of per event
export const saveSettleMs = 250

const defaultProfile: LayoutProfile = {
  mode: 'focused',
  focused: { pinnedSessionIds: [] },
  tile: { tree: null },
}

// parsePinned keeps the string ids in pin order, dropping anything else
function parsePinned(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((id): id is string => typeof id === 'string')
}

export function loadProfile(): LayoutProfile {
  return readStored(
    storageKey,
    (raw) => {
      const parsed = raw as Partial<LayoutProfile>
      const mode: WorkspaceMode = parsed.mode === 'tile' ? 'tile' : 'focused'
      return {
        mode,
        focused: {
          selectedSessionId:
            typeof parsed.focused?.selectedSessionId === 'string'
              ? parsed.focused.selectedSessionId
              : undefined,
          pinnedSessionIds: parsePinned(parsed.focused?.pinnedSessionIds),
        },
        tile: {
          tree: parseTree(parsed.tile?.tree),
          focusedPaneId:
            typeof parsed.tile?.focusedPaneId === 'string' ? parsed.tile.focusedPaneId : undefined,
        },
      }
    },
    { ...defaultProfile },
  )
}

function saveProfile(profile: LayoutProfile): void {
  writeStored(storageKey, profile) // persisting the layout is best effort
}

// --- the module store ---

let current: LayoutProfile = loadProfile()
let timer: number | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function emitView(): void {
  view = { profile: current, setMode, selectFocusedSession, togglePinnedSession, setTileLayout }
  emit()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

// flush writes a still-pending save now; a live timer means one is pending
function flush(): void {
  if (timer === null) return // clean: storage already holds it
  window.clearTimeout(timer)
  timer = null
  saveProfile(current)
}

// Leaving or hiding the page flushes a still-pending save, so a reload never
// loses the arrangement.
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flush)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush()
  })
}

// update applies one patch, re-rendering every reader at once while the
// storage write settles on the debounce.
function update(patch: (prev: LayoutProfile) => LayoutProfile): void {
  current = patch(current)
  emitView()
  if (timer !== null) window.clearTimeout(timer)
  timer = window.setTimeout(flush, saveSettleMs)
}

function setMode(mode: WorkspaceMode): void {
  update((prev) => ({ ...prev, mode }))
}

function selectFocusedSession(sessionId: string | undefined): void {
  update((prev) => ({ ...prev, focused: { ...prev.focused, selectedSessionId: sessionId } }))
}

function togglePinnedSession(sessionId: string): void {
  update((prev) => {
    const pinned = prev.focused.pinnedSessionIds
    const next = pinned.includes(sessionId)
      ? pinned.filter((id) => id !== sessionId)
      : [...pinned, sessionId]
    return { ...prev, focused: { ...prev.focused, pinnedSessionIds: next } }
  })
}

function setTileLayout(tile: TileLayout): void {
  update((prev) => ({ ...prev, tile }))
}

interface LayoutProfileStore {
  profile: LayoutProfile
  setMode: (mode: WorkspaceMode) => void
  selectFocusedSession: (sessionId: string | undefined) => void
  togglePinnedSession: (sessionId: string) => void
  setTileLayout: (tile: TileLayout) => void
}

// the flattened public shape, rebuilt on every emit so getSnapshot answers one
// stable object between notifications
let view: LayoutProfileStore = {
  profile: current,
  setMode,
  selectFocusedSession,
  togglePinnedSession,
  setTileLayout,
}

function snapshot(): LayoutProfileStore {
  return view
}

// useLayoutProfile reads the shared profile store, so every surface follows
// the one arrangement and its writes settle onto storage together.
export function useLayoutProfile(): LayoutProfileStore {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

// resetLayoutProfileForTest reloads the store from storage between tests,
// orphaning any pending save so a late flush cannot leak across cases.
export function resetLayoutProfileForTest(): void {
  if (timer !== null) {
    window.clearTimeout(timer)
    timer = null
  }
  current = loadProfile()
  emitView()
}
