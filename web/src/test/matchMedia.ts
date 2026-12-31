import { vi } from 'vitest'

import { mobileLayout } from '../hooks/useMediaQuery'

// stubCoarsePointer reports a touch-primary device: only the coarse-pointer
// query matches, and the stand-in carries the listener surface useMediaQuery
// subscribes through.
export function stubCoarsePointer(): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)',
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
  }))
}

// coarseImport re-imports a module with matchMedia reporting a touch-primary
// device: module-scope gates read the stub only through a fresh import.
export async function coarseImport<T>(load: () => Promise<T>): Promise<T> {
  stubCoarsePointer()
  vi.resetModules()
  return load()
}

// stubSwitchableLayout starts desktop and hands back the switch: calling it
// crosses the shared 48rem breakpoint mid-test, flipping the match and firing
// the change listeners useMediaQuery subscribes through.
export function stubSwitchableLayout(): (mobile: boolean) => void {
  let mobile = false
  const listeners = new Set<() => void>()
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return query === mobileLayout ? mobile : false
    },
    media: query,
    onchange: null,
    addEventListener: (_type: string, cb: () => void) => {
      listeners.add(cb)
    },
    removeEventListener: (_type: string, cb: () => void) => {
      listeners.delete(cb)
    },
  }))
  return (next: boolean) => {
    mobile = next
    listeners.forEach((cb) => cb())
  }
}

// stubPhoneLayout pins the shared 48rem breakpoint as matching, so
// breakpoint-switched screens mount their card presentation, everything else
// stays desktop.
export function stubPhoneLayout(): void {
  stubSwitchableLayout()(true)
}
