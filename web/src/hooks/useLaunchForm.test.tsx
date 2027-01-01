import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AuthProvider } from '../providers/auth'
import { useLaunchForm } from './useLaunchForm'
import type { LaunchTarget } from '../ui/LaunchFormFields'

// The launch form body every launcher surface shares: the workspace pick with
// its custom reveal, the model select, and the busy/error flow around
// fleet.launch. Targets stay with each surface.

function FormProbe({ options = [], target }: { options?: string[]; target: LaunchTarget }) {
  const form = useLaunchForm(options)
  return (
    <div>
      <select
        aria-label="workspace"
        value={form.workspaceChoice}
        onChange={(ev) => form.setWorkspaceChoice(ev.target.value)}
      >
        <option value="">Custom path…</option>
        <option value="/w">/w</option>
      </select>
      <input
        aria-label="custom"
        value={form.customWorkspace}
        onChange={(ev) => form.setCustomWorkspace(ev.target.value)}
      />
      <select
        aria-label="model"
        value={form.model}
        onChange={(ev) => form.setModel(ev.target.value)}
      >
        <option value="">ajent default</option>
        <option value="p/m">p/m</option>
      </select>
      <span data-testid="busy">{String(form.busy)}</span>
      <span data-testid="error">{form.error}</span>
      <span data-testid="workspace">{form.workspace}</span>
      <button
        type="button"
        onClick={() =>
          void form.launch(target).then((res) => {
            if (res !== null)
              window.dispatchEvent(new CustomEvent('launched', { detail: res.sessionId }))
          })
        }
      >
        launch
      </button>
    </div>
  )
}

// renderProbe mounts inside AuthProvider, the home source reportLaunchGroup
// folds $HOME out of toast paths with.
function renderProbe(ui: React.ReactElement) {
  return render(<AuthProvider>{ui}</AuthProvider>)
}

function stubFetch(respond: (body: Record<string, unknown>) => Response) {
  const spy = vi.fn(async (url: string | URL, init?: RequestInit) => {
    // the form reads auth for home, folding $HOME out of toast paths
    if (String(url).split('?')[0] === '/api/me') {
      return Response.json({ username: 'you', via: 'cookie', home: '/home/you' })
    }
    return respond(JSON.parse(String(init?.body ?? '{}')))
  })
  vi.stubGlobal('fetch', spy)
  return spy
}

// launchCalls drops the auth read every mount triggers
function launchCalls(spy: ReturnType<typeof stubFetch>) {
  return spy.mock.calls.filter(([u]) => String(u).split('?')[0] === '/api/sessions')
}

describe('useLaunchForm', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('seeds the most recent workspace once options arrive', async () => {
    const view = renderProbe(<FormProbe target={{ mode: 'new' }} />)
    expect(screen.getByTestId('workspace')).toHaveTextContent('')

    // the first option is the most recent known workspace
    view.rerender(
      <AuthProvider>
        <FormProbe options={['/recent', '/older']} target={{ mode: 'new' }} />
      </AuthProvider>,
    )
    await waitFor(() => expect(screen.getByTestId('workspace')).toHaveTextContent('/recent'))

    // the seed lands once: a later refresh of the same options adds nothing
    view.rerender(
      <AuthProvider>
        <FormProbe options={['/other', '/recent']} target={{ mode: 'new' }} />
      </AuthProvider>,
    )
    expect(screen.getByTestId('workspace')).toHaveTextContent('/recent')
  })

  it('never overwrites a touched form with late options', async () => {
    const user = userEvent.setup()
    const view = renderProbe(<FormProbe options={['/recent']} target={{ mode: 'new' }} />)
    await waitFor(() => expect(screen.getByTestId('workspace')).toHaveTextContent('/recent'))

    // the user picks the custom reveal and types a path: the form is theirs now
    await user.selectOptions(screen.getByLabelText('workspace'), '')
    await user.type(screen.getByLabelText('custom'), '/mine')
    expect(screen.getByTestId('workspace')).toHaveTextContent('/mine')

    view.rerender(
      <AuthProvider>
        <FormProbe options={['/later', '/recent']} target={{ mode: 'new' }} />
      </AuthProvider>,
    )
    expect(screen.getByTestId('workspace')).toHaveTextContent('/mine')
  })

  it('keeps the empty-workspace validation when no options exist', async () => {
    const user = userEvent.setup()
    const spy = stubFetch(() => Response.json({ sessionId: '01NEW' }))
    renderProbe(<FormProbe target={{ mode: 'new' }} />)

    await user.click(screen.getByRole('button', { name: 'launch' }))

    expect(screen.getByTestId('error')).toHaveTextContent(
      'Pick the working directory to start under.',
    )
    expect(launchCalls(spy)).toHaveLength(0)
  })

  it('resolves the workspace from the choice or the custom reveal', async () => {
    const user = userEvent.setup()
    stubFetch(() => Response.json({ sessionId: '01NEW' }))
    renderProbe(<FormProbe target={{ mode: 'new' }} />)

    expect(screen.getByTestId('workspace')).toHaveTextContent('')
    await user.type(screen.getByLabelText('custom'), '/custom/path')
    expect(screen.getByTestId('workspace')).toHaveTextContent('/custom/path')

    await user.selectOptions(screen.getByLabelText('workspace'), '/w')
    expect(screen.getByTestId('workspace')).toHaveTextContent('/w')
  })

  it('posts the surface target with the resolved workspace and model', async () => {
    const user = userEvent.setup()
    const spy = stubFetch(() => Response.json({ sessionId: '01NEW' }))
    renderProbe(<FormProbe target={{ mode: 'resume', target: '01OLD' }} />)

    await user.selectOptions(screen.getByLabelText('workspace'), '/w')
    await user.selectOptions(screen.getByLabelText('model'), 'p/m')
    await user.click(screen.getByRole('button', { name: 'launch' }))

    const calls = launchCalls(spy)
    expect(calls).toHaveLength(1)
    expect(JSON.parse(String(calls[0]![1]?.body))).toEqual({
      workspace: '/w',
      mode: 'resume',
      target: '01OLD',
      model: 'p/m',
    })
  })

  it('omits the model when the default rides', async () => {
    const user = userEvent.setup()
    const spy = stubFetch(() => Response.json({ sessionId: '01NEW' }))
    renderProbe(<FormProbe target={{ mode: 'new' }} />)

    await user.selectOptions(screen.getByLabelText('workspace'), '/w')
    await user.click(screen.getByRole('button', { name: 'launch' }))

    const body = JSON.parse(String(launchCalls(spy)[0]![1]?.body))
    expect(body).toEqual({ workspace: '/w', mode: 'new' })
    expect('model' in body).toBe(false)
  })

  it('resolves the launched session id on success', async () => {
    const user = userEvent.setup()
    stubFetch(() => Response.json({ sessionId: '01NEW' }))
    const launched: string[] = []
    const onLaunched = (ev: Event) => launched.push((ev as CustomEvent<string>).detail)
    window.addEventListener('launched', onLaunched)
    renderProbe(<FormProbe target={{ mode: 'new' }} />)

    try {
      await user.selectOptions(screen.getByLabelText('workspace'), '/w')
      await user.click(screen.getByRole('button', { name: 'launch' }))
      await vi.waitFor(() => expect(launched).toEqual(['01NEW']))
      expect(screen.getByTestId('error')).toHaveTextContent('')
    } finally {
      window.removeEventListener('launched', onLaunched)
    }
  })

  it('surfaces a refusal, returns null and re-enables', async () => {
    const user = userEvent.setup()
    stubFetch(() =>
      Response.json({ error: 'invalid_request', message: 'workspace missing' }, { status: 400 }),
    )
    const launched: string[] = []
    const onLaunched = (ev: Event) => launched.push((ev as CustomEvent<string>).detail)
    window.addEventListener('launched', onLaunched)
    renderProbe(<FormProbe target={{ mode: 'new' }} />)

    try {
      await user.selectOptions(screen.getByLabelText('workspace'), '/w')
      await user.click(screen.getByRole('button', { name: 'launch' }))

      await vi.waitFor(() =>
        expect(screen.getByTestId('error')).toHaveTextContent('workspace missing'),
      )
      expect(screen.getByTestId('busy')).toHaveTextContent('false')
      expect(launched).toEqual([])
    } finally {
      window.removeEventListener('launched', onLaunched)
    }
  })

  it('surfaces a still-starting launch without a session to open', async () => {
    const user = userEvent.setup()
    // the 202 shape: process facts ride the result, the session id does not
    stubFetch(() => Response.json({ pid: 42, workspace: '/w', pending: true }, { status: 202 }))
    const launched: string[] = []
    const onLaunched = (ev: Event) => launched.push((ev as CustomEvent<string>).detail)
    window.addEventListener('launched', onLaunched)
    renderProbe(<FormProbe target={{ mode: 'new' }} />)

    try {
      await user.selectOptions(screen.getByLabelText('workspace'), '/w')
      await user.click(screen.getByRole('button', { name: 'launch' }))

      await vi.waitFor(() =>
        expect(screen.getByTestId('error')).toHaveTextContent(/Still starting/),
      )
      expect(screen.getByTestId('busy')).toHaveTextContent('false')
      expect(launched).toEqual([])
    } finally {
      window.removeEventListener('launched', onLaunched)
    }
  })
})
