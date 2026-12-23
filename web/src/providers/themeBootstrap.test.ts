import indexHtml from '../../index.html?raw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { chromeColors } from './theme'

// index.html's head script applies the stored theme and its browser chrome
// color before first paint, these tests pin its decision rules to
// SwarmProvider's startup resolution and the shared chrome colors so the
// inline script, the static meta and the provider cannot drift apart.

// The meta content the static document ships before the script runs.
const staticChromeColor = (): string =>
  /<meta name="theme-color" content="([^"]+)" data-theme-color/.exec(indexHtml)?.[1] ?? ''

// Evaluates the head script against jsdom's globals, returning the theme and
// chrome color it left behind.
function runBootstrap(): { theme: string | undefined; chrome: string | null } {
  const script = /<script id="theme-bootstrap">([\s\S]*?)<\/script>/.exec(indexHtml)?.[1] ?? ''
  expect(script).toBeTruthy() // guard against a silently renamed tag
  new Function(script)()
  return {
    theme: document.documentElement.dataset.theme,
    chrome: meta.getAttribute('content'),
  }
}

// jsdom ships no matchMedia, tests that exercise the scheme fallback stub it.
function stubScheme(prefersLight: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: prefersLight && query.includes('light'),
  }))
}

// jsdom serves a bare document, recreate the head's meta for the script.
let meta: HTMLMetaElement

describe('theme bootstrap script', () => {
  beforeEach(() => {
    meta = document.createElement('meta')
    meta.setAttribute('name', 'theme-color')
    meta.setAttribute('data-theme-color', '')
    meta.setAttribute('content', staticChromeColor())
    document.head.appendChild(meta)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    localStorage.clear()
    meta.remove()
    delete document.documentElement.dataset.theme
  })

  it('static document default is dark chrome', () => {
    expect(staticChromeColor()).toBe(chromeColors.dark)
  })

  it('stored light wins over dark system', () => {
    stubScheme(false)
    localStorage.setItem('swarm.theme', 'light')
    expect(runBootstrap()).toEqual({ theme: 'light', chrome: chromeColors.light })
  })

  it('stored dark wins over light system', () => {
    stubScheme(true)
    localStorage.setItem('swarm.theme', 'dark')
    expect(runBootstrap()).toEqual({ theme: 'dark', chrome: chromeColors.dark })
  })

  it('invalid stored value falls back to scheme', () => {
    stubScheme(true)
    localStorage.setItem('swarm.theme', 'system')
    expect(runBootstrap()).toEqual({ theme: 'light', chrome: chromeColors.light })
  })

  it('missing storage follows system preference', () => {
    stubScheme(false)
    expect(runBootstrap()).toEqual({ theme: 'dark', chrome: chromeColors.dark })
  })

  it('no match media defaults to dark', () => {
    expect(runBootstrap()).toEqual({ theme: 'dark', chrome: chromeColors.dark })
  })

  it('storage failure falls back to scheme', () => {
    stubScheme(true)
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied')
    })
    expect(runBootstrap()).toEqual({ theme: 'light', chrome: chromeColors.light })
  })
})
