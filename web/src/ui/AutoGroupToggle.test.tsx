import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AutoGroupToggle } from './AutoGroupToggle'
import { resetSettingsForTest, setTitleModel } from '../state/settingsStore'

// The swarm-level launch grouping switch: reads its stored state through the
// shared settings cache, flips optimistically through a PUT that carries only
// the autoGroup field, keeps two mounted toggles on one value, and reports
// read and write failures inline with a description.

afterEach(() => {
  vi.unstubAllGlobals()
})

beforeEach(() => {
  resetSettingsForTest()
})

function mockBackend(stored: boolean | undefined, put?: (on: boolean) => Response) {
  return vi.fn(async (url: string | URL, init?: RequestInit) => {
    const path = String(url).split('?')[0]
    if (path === '/api/settings') {
      if (init?.method === 'PUT')
        return put?.(JSON.parse(String(init.body)).autoGroup) ?? Response.json({ autoGroup: true })
      // an undefined field stands for an older server that never answered it
      return Response.json(stored === undefined ? { titleModel: '' } : { autoGroup: stored })
    }
    throw new Error(`unexpected fetch ${String(url)}`)
  })
}

describe('AutoGroupToggle', () => {
  it('defaults on and stores the flip through a focused write', async () => {
    const put = vi.fn((on: boolean) => Response.json({ titleModel: '', autoGroup: on }))
    vi.stubGlobal('fetch', mockBackend(undefined, put))
    render(<AutoGroupToggle />)

    const box = await screen.findByRole('checkbox', { name: /group new launches/i })
    await vi.waitFor(() => expect(box).toBeEnabled())
    expect(box).toBeChecked() // absent reads as the default

    await userEvent.click(box)
    expect(put).toHaveBeenCalledWith(false)
    await vi.waitFor(() => expect(box).not.toBeChecked())
  })

  it('reads a stored off state back after the flip', async () => {
    vi.stubGlobal(
      'fetch',
      mockBackend(true, (on) => Response.json({ titleModel: '', autoGroup: on })),
    )
    render(<AutoGroupToggle />)

    const box = await screen.findByRole('checkbox', { name: /group new launches/i })
    await vi.waitFor(() => expect(box).toBeEnabled())
    expect(box).toBeChecked()

    await userEvent.click(box)
    // the PUT reply's stored value wins, a second flip writes true
    await vi.waitFor(() => expect(box).not.toBeChecked())
    await userEvent.click(box)
    await vi.waitFor(() => expect(box).toBeChecked())
  })

  it('keeps two mounted toggles on one value', async () => {
    const put = vi.fn((on: boolean) => Response.json({ titleModel: '', autoGroup: on }))
    vi.stubGlobal('fetch', mockBackend(true, put))
    render(
      <>
        <AutoGroupToggle />
        <AutoGroupToggle />
      </>,
    )

    const boxes = await screen.findAllByRole('checkbox', { name: /group new launches/i })
    expect(boxes).toHaveLength(2)
    await vi.waitFor(() => expect(boxes[0]).toBeEnabled())

    // the rail footer and the settings dialog can never disagree
    await userEvent.click(boxes[0])
    await vi.waitFor(() => expect(boxes[1]).not.toBeChecked())
  })

  it('saves independently of a titling-model write in flight', async () => {
    let settleTitle: ((res: Response) => void) | undefined
    const putAuto = vi.fn((on: boolean) => Response.json({ titleModel: '', autoGroup: on }))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const path = String(url).split('?')[0]
        if (path !== '/api/settings') throw new Error(`unexpected fetch ${path}`)
        if (init?.method !== 'PUT') return Response.json({ titleModel: '', autoGroup: true })
        const body = JSON.parse(String(init.body))
        // the titling write hangs until the end of the test
        if ('titleModel' in body) {
          return new Promise<Response>((resolve) => (settleTitle = resolve))
        }
        return putAuto(body.autoGroup)
      }),
    )
    render(<AutoGroupToggle />)

    const box = await screen.findByRole('checkbox', { name: /group new launches/i })
    await vi.waitFor(() => expect(box).toBeEnabled())

    act(() => void setTitleModel('namer-model'))
    // one setting's write neither blocks nor disables the other
    expect(box).toBeEnabled()
    await userEvent.click(box)
    expect(putAuto).toHaveBeenCalledWith(false)
    await vi.waitFor(() => expect(box).not.toBeChecked())
    await vi.waitFor(() => expect(settleTitle).toBeDefined())

    // settling the older write changes nothing here
    settleTitle!(Response.json({ titleModel: 'namer-model', autoGroup: false }))
    await vi.waitFor(() => expect(box).not.toBeChecked())
  })

  it('reports a failed write and keeps its state', async () => {
    vi.stubGlobal(
      'fetch',
      mockBackend(true, () => Response.json({}, { status: 500 })),
    )
    render(<AutoGroupToggle />)

    const box = await screen.findByRole('checkbox', { name: /group new launches/i })
    await vi.waitFor(() => expect(box).toBeEnabled())
    await userEvent.click(box)
    // the coded refusal's own copy renders, the stored state stands
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/internal error|failed/)
    expect(box).toBeChecked()
    expect(box).toHaveAccessibleDescription(alert.textContent ?? '')
  })

  it('reports a failed read and keeps the control usable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({}, { status: 500 })),
    )
    render(<AutoGroupToggle />)

    const box = await screen.findByRole('checkbox', { name: /group new launches/i })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Reading the settings failed|internal error|failed/,
    )
    expect(box).toBeEnabled()
  })
})
