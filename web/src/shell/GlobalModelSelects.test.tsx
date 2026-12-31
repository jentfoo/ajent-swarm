import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GlobalModelSelects } from './GlobalModelSelects'
import type { ModelState } from '../api/types'
import { resetSettingsForTest } from '../state/settingsStore'

// The swarm-level model pickers: the titling model, then the two role models
// every ajent session starts with. Registry union options grouped per
// provider, the default selection for an unset value, a stored-but-missing
// model flagged rather than silently dropped, and a null payload (older
// server) degrading to the default entry instead of crashing.
const model = (key: string, short: string): ModelState => ({
  key,
  short,
  window: 0,
  caps: { reasoning: false, images: false, parallelToolCalls: false },
})

const REGISTRY = [model('a/sonnet', 'sonnet'), model('a/haiku', 'haiku')]

afterEach(() => {
  vi.unstubAllGlobals()
})

beforeEach(() => {
  resetSettingsForTest()
})

function mockBackend(
  stored: string,
  put?: (model: string) => Response,
  registry: ModelState[] | null = REGISTRY,
) {
  return vi.fn(async (url: string | URL, init?: RequestInit) => {
    const path = String(url).split('?')[0]
    if (path === '/api/settings') {
      if (init?.method === 'PUT')
        return put?.(JSON.parse(String(init.body)).titleModel) ?? Response.json({})
      return Response.json({ titleModel: stored })
    }
    if (path === '/api/models/options') return Response.json(registry)
    throw new Error(`unexpected fetch ${String(url)}`)
  })
}

describe('GlobalModelSelects', () => {
  it('reads the stored model and lists the registry beside the default', async () => {
    vi.stubGlobal('fetch', mockBackend('a/haiku'))
    render(<GlobalModelSelects />)

    const select = await screen.findByLabelText('Session titling model')
    await vi.waitFor(() => expect(select).toBeEnabled())
    expect(select).toHaveValue('a/haiku')
    expect([...select.querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'Session model (default)',
      'sonnet',
      'haiku',
    ])
  })

  it('flags a stored model that has gone missing from the registries', async () => {
    vi.stubGlobal('fetch', mockBackend('a/gone'))
    render(<GlobalModelSelects />)

    const select = await screen.findByLabelText('Session titling model')
    await vi.waitFor(() => expect(select).toBeEnabled())
    expect(select).toHaveValue('a/gone')
    expect(screen.getByText('a/gone (missing)')).toBeInTheDocument()
  })

  it('groups options per provider and keeps the full key as the value', async () => {
    // same short name under two providers plus a bare key with no slash
    vi.stubGlobal(
      'fetch',
      mockBackend('z/gone', undefined, [
        model('anthropic/sonnet', 'sonnet'),
        model('openai/sonnet', 'sonnet'),
        model('local-tuned', 'local-tuned'),
      ]),
    )
    render(<GlobalModelSelects />)

    const select = await screen.findByLabelText('Session titling model')
    await vi.waitFor(() => expect(select).toBeEnabled())
    expect(select).toHaveValue('z/gone')
    const groups = [...select.querySelectorAll('optgroup')]
    expect(groups.map((g) => g.getAttribute('label'))).toEqual(['anthropic', 'openai'])
    // every option keeps its full key as the value, inside or outside a group
    expect([...select.querySelectorAll('option')].map((o) => o.value)).toEqual([
      '',
      'anthropic/sonnet',
      'openai/sonnet',
      'local-tuned',
      'z/gone',
    ])
    // keys without a provider prefix and the stored-but-missing model render
    // ungrouped with their full key text
    const topLevel = [...select.children].filter((el) => el.tagName === 'OPTION')
    expect(topLevel.map((o) => o.textContent)).toEqual([
      'Session model (default)',
      'local-tuned',
      'z/gone (missing)',
    ])
  })

  it('degrades a null options payload to the default entry', async () => {
    vi.stubGlobal('fetch', mockBackend('', undefined, null))
    render(<GlobalModelSelects />)

    const select = await screen.findByLabelText('Session titling model')
    await vi.waitFor(() => expect(select).toBeEnabled())
    expect([...select.querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'Session model (default)',
    ])
  })

  it('saves the pick and switches to the default', async () => {
    const fetchSpy = mockBackend('', (model) => Response.json({ titleModel: model }))
    vi.stubGlobal('fetch', fetchSpy)
    render(<GlobalModelSelects />)

    const user = userEvent.setup()
    const select = await screen.findByLabelText('Session titling model')
    await vi.waitFor(() => expect(select).toBeEnabled())
    await user.selectOptions(select, 'a/sonnet')
    await vi.waitFor(() => {
      const puts = fetchSpy.mock.calls.filter(([, init]) => init?.method === 'PUT')
      expect(puts).toHaveLength(1)
      expect(JSON.parse(String(puts[0]![1]?.body)).titleModel).toBe('a/sonnet')
    })
    expect(screen.getByLabelText('Session titling model')).toHaveValue('a/sonnet')

    await user.selectOptions(screen.getByLabelText('Session titling model'), '')
    await vi.waitFor(() => {
      const puts = fetchSpy.mock.calls.filter(([, init]) => init?.method === 'PUT')
      expect(puts).toHaveLength(2)
      expect(JSON.parse(String(puts[1]![1]?.body)).titleModel).toBe('')
    })
  })

  it('surfaces a refused save as an error without losing the selection', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const path = String(url).split('?')[0]
        if (path === '/api/settings') {
          if (init?.method === 'PUT') {
            return Response.json(
              { error: 'internal_error', message: 'writing the setting failed' },
              { status: 500 },
            )
          }
          return Response.json({ titleModel: '' })
        }
        if (path === '/api/models/options') return Response.json(REGISTRY)
        throw new Error(`unexpected fetch ${String(url)}`)
      }),
    )
    render(<GlobalModelSelects />)

    const user = userEvent.setup()
    const select = await screen.findByLabelText('Session titling model')
    await vi.waitFor(() => expect(select).toBeEnabled())
    await user.selectOptions(select, 'a/sonnet')
    // ApiError renders through describeError, which keeps the server detail
    await screen.findByText('writing the setting failed')
    // the failed pick never moved the stored value
    expect(screen.getByLabelText('Session titling model')).toHaveValue('')
  })

  it('surfaces a refused read and keeps the picker usable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({}, { status: 500 })),
    )
    render(<GlobalModelSelects />)

    // every picker carries the same read failure, none stays disabled by it
    const alerts = await screen.findAllByRole('alert')
    expect(alerts).toHaveLength(3)
    for (const alert of alerts) {
      expect(alert).toHaveTextContent(/Reading the settings failed|internal error|failed/)
    }
    for (const label of [
      'Session titling model',
      'Sub-agent model',
      'Permission classifier model',
    ]) {
      expect(screen.getByLabelText(label)).toBeEnabled()
    }
  })

  // roleBackend answers the settings document, folding each PUT body into the
  // reply the way the server echoes the whole document back
  function roleBackend(doc: Record<string, unknown>, registry: ModelState[] | null = REGISTRY) {
    return vi.fn(async (url: string | URL, init?: RequestInit) => {
      const path = String(url).split('?')[0]
      if (path === '/api/settings') {
        if (init?.method === 'PUT') {
          return Response.json({ ...doc, ...JSON.parse(String(init.body)) })
        }
        return Response.json(doc)
      }
      if (path === '/api/models/options') return Response.json(registry)
      throw new Error(`unexpected fetch ${String(url)}`)
    })
  }

  it('lists the role models directly below the titling model', async () => {
    vi.stubGlobal('fetch', mockBackend(''))
    render(<GlobalModelSelects />)

    const selects = await screen.findAllByRole('combobox')
    await vi.waitFor(() => expect(selects[0]).toBeEnabled())
    expect(selects.map((s) => s.getAttribute('aria-label'))).toEqual([
      'Session titling model',
      'Sub-agent model',
      'Permission classifier model',
    ])
    // each offers the registry union beside the session model default, and an
    // unset role reads as that default
    for (const s of selects) {
      expect(s).toHaveValue('')
      expect(s.querySelectorAll('option')[0]).toHaveTextContent('Session model (default)')
      expect(s.querySelectorAll('option')).toHaveLength(3)
    }
    expect(screen.getByText(/A running session adopts a change on \/reload\./)).toBeInTheDocument()
  })

  it('saves each role model through its own field and clears to the default', async () => {
    const fetchSpy = roleBackend({ subagentModel: 'a/haiku', classifierModel: '' })
    vi.stubGlobal('fetch', fetchSpy)
    render(<GlobalModelSelects />)

    const user = userEvent.setup()
    const sub = await screen.findByLabelText('Sub-agent model')
    await vi.waitFor(() => expect(sub).toBeEnabled())
    expect(sub).toHaveValue('a/haiku')
    expect(screen.getByLabelText('Permission classifier model')).toHaveValue('')

    await user.selectOptions(screen.getByLabelText('Permission classifier model'), 'a/sonnet')
    await vi.waitFor(() => {
      const puts = fetchSpy.mock.calls.filter(([, init]) => init?.method === 'PUT')
      expect(puts).toHaveLength(1)
      // one field per request, nothing else rides along
      expect(JSON.parse(String(puts[0]![1]?.body))).toEqual({ classifierModel: 'a/sonnet' })
    })
    expect(screen.getByLabelText('Permission classifier model')).toHaveValue('a/sonnet')

    // the default entry clears the stored key so the role follows the session
    await user.selectOptions(screen.getByLabelText('Sub-agent model'), '')
    await vi.waitFor(() => {
      const puts = fetchSpy.mock.calls.filter(([, init]) => init?.method === 'PUT')
      expect(puts).toHaveLength(2)
      expect(JSON.parse(String(puts[1]![1]?.body))).toEqual({ subagentModel: '' })
    })
    expect(screen.getByLabelText('Sub-agent model')).toHaveValue('')
    // one pick never disturbs its sibling
    expect(screen.getByLabelText('Permission classifier model')).toHaveValue('a/sonnet')
  })

  it('surfaces a refused role model save under its own picker', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const path = String(url).split('?')[0]
        if (path === '/api/settings') {
          if (init?.method === 'PUT') {
            return Response.json(
              { error: 'internal_error', message: 'writing the setting failed' },
              { status: 500 },
            )
          }
          return Response.json({ subagentModel: '', classifierModel: 'a/haiku' })
        }
        if (path === '/api/models/options') return Response.json(REGISTRY)
        throw new Error(`unexpected fetch ${String(url)}`)
      }),
    )
    render(<GlobalModelSelects />)

    const user = userEvent.setup()
    const sub = await screen.findByLabelText('Sub-agent model')
    await vi.waitFor(() => expect(sub).toBeEnabled())
    await user.selectOptions(sub, 'a/sonnet')
    expect(await screen.findByText('writing the setting failed')).toBeInTheDocument()
    // the failed pick never moved the stored value, its sibling shows no error
    expect(screen.getByLabelText('Sub-agent model')).toHaveValue('')
    expect(screen.getByLabelText('Permission classifier model')).toHaveAccessibleDescription('')
  })

  it('stands the role pickers down with the reason when ajent config is unreadable', async () => {
    vi.stubGlobal(
      'fetch',
      roleBackend({
        titleModel: 'a/haiku',
        roleModelsError: 'parse ~/.ajent/config.json: unexpected end of JSON input',
      }),
    )
    render(<GlobalModelSelects />)

    // the titling model stays usable, the role pickers say why they stand down
    const title = await screen.findByLabelText('Session titling model')
    await vi.waitFor(() => expect(title).toBeEnabled())
    expect(title).toHaveValue('a/haiku')
    expect(title).toHaveAccessibleDescription('')
    for (const label of ['Sub-agent model', 'Permission classifier model']) {
      expect(screen.getByLabelText(label)).toBeDisabled()
      expect(screen.getByLabelText(label)).toHaveAccessibleDescription(
        'parse ~/.ajent/config.json: unexpected end of JSON input',
      )
    }
  })

  it('flags a stored role model no registry lists', async () => {
    vi.stubGlobal('fetch', roleBackend({ classifierModel: 'a/gone' }))
    render(<GlobalModelSelects />)

    const classifier = await screen.findByLabelText('Permission classifier model')
    await vi.waitFor(() => expect(classifier).toBeEnabled())
    expect(classifier).toHaveValue('a/gone')
    expect(screen.getByText('a/gone (missing)')).toBeInTheDocument()
  })

  it('keeps a stored role model unflagged while no registry is live', async () => {
    vi.stubGlobal('fetch', roleBackend({ classifierModel: 'a/gone' }, null))
    render(<GlobalModelSelects />)

    const classifier = await screen.findByLabelText('Permission classifier model')
    await vi.waitFor(() => expect(classifier).toBeEnabled())
    // nothing can contradict the key yet, so it shows plain rather than missing
    expect(classifier).toHaveValue('a/gone')
    expect(screen.getByText('a/gone')).toBeInTheDocument()
    expect(screen.queryByText('a/gone (missing)')).not.toBeInTheDocument()
  })
})
