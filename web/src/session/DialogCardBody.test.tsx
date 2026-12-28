import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DialogCardBody } from './DialogCardBody'
import type { InteractionPending } from '../api/types'

// The shared card body both docks render: shape dispatch and the permit note
// machine are one implementation, while layout only swaps control arrangement.
// Compact names a head card's options with digits and may take the caret,
// touch stacks full-width buttons and never steals focus.

const base = (overrides: Partial<InteractionPending>): InteractionPending => ({
  id: 42,
  kind: 'pick',
  prompt: 'Proceed?',
  ...overrides,
})

function stubFetch(reply: Record<string, unknown>) {
  const bodies: Record<string, unknown>[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string | URL, init?: RequestInit) => {
      if (init?.body) bodies.push(JSON.parse(String(init.body)))
      return Response.json(reply)
    }),
  )
  return bodies
}

// stubErrorResponse answers every post with a refusal, so resolve errors render.
function stubErrorResponse() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({ error: 'unexpected', message: 'mid-run fault' }, { status: 500 }),
    ),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

function renderBody(
  dialog: InteractionPending,
  layout: 'compact' | 'touch',
  head = false,
  onNoteIntent = vi.fn(),
) {
  const onAnsweredLocally = vi.fn()
  const onAnswerOutcome = vi.fn()
  render(
    <DialogCardBody
      dialog={dialog}
      sessionId="01S"
      layout={layout}
      head={head}
      onAnsweredLocally={onAnsweredLocally}
      onAnswerOutcome={onAnswerOutcome}
      onNoteIntent={onNoteIntent}
    />,
  )
  return { onAnsweredLocally, onAnswerOutcome, onNoteIntent }
}

const layouts = ['compact', 'touch'] as const

describe('DialogCardBody arrangement', () => {
  it('joins compact options in one actions row, digits on the head alone', () => {
    renderBody(base({ options: ['allow', 'deny'] }), 'compact')
    const allow = screen.getByRole('button', { name: 'allow' })
    expect(allow.closest('.dialog-actions')).not.toBeNull()
    expect(allow).not.toHaveAttribute('aria-keyshortcuts') // a stacked card, not the head
  })

  it('stacks touch options as full-width choice buttons', () => {
    renderBody(base({ options: ['permit', 'deny'] }), 'touch')

    for (const name of ['permit', 'deny']) {
      const button = screen.getByRole('button', { name })
      expect(button).toHaveClass('dialog-choice')
      expect(button.closest('.dialog-actions')).toBeNull()
      expect(button.querySelector('.dialog-digit')).toBeNull()
      expect(button).not.toHaveAttribute('aria-keyshortcuts')
    }
  })

  it('names options with digits on a compact head card only', () => {
    renderBody(base({ options: ['allow', 'deny'] }), 'compact', true)

    const allow = screen.getByRole('button', { name: 'allow' })
    expect(allow).toHaveAttribute('aria-keyshortcuts', '1')
    expect(allow.querySelector('.dialog-digit')).toHaveTextContent('1')
    expect(screen.getByRole('button', { name: 'deny' })).toHaveAttribute('aria-keyshortcuts', '2')
  })

  it.each(layouts)('answers %s picks by visible position', async (layout) => {
    const bodies = stubFetch({ settled: false })
    renderBody(base({ options: ['allow', 'deny'] }), layout)

    await userEvent.click(screen.getByRole('button', { name: 'deny' }))
    expect(bodies.at(-1)).toEqual({ dialogId: 42, index: 1 })
  })

  it.each(layouts)('confirms %s multi picks with the checked indexes', async (layout) => {
    const bodies = stubFetch({ settled: false })
    renderBody(base({ options: ['a', 'b'], multi: true }), layout)
    await userEvent.click(screen.getAllByRole('checkbox')[1])

    // compact confirms from the shared actions row, touch rides its own
    // primary button inside the list, both answer the same indexes
    const confirm = screen.getByRole('button', { name: 'Confirm' })
    if (layout === 'compact') expect(confirm.closest('.dialog-actions')).not.toBeNull()
    else {
      expect(confirm.closest('.multipick')).not.toBeNull()
      expect(confirm).toHaveClass('primary')
    }

    await userEvent.click(confirm)
    expect(bodies.at(-1)).toEqual({ dialogId: 42, indexes: [1] })
  })
})

// The autofocus decision is the head grant alone (dialog-focus-policy.md):
// compact head cards take the caret on mount and keep it against later
// arrivals, everything else never steals focus.
describe('DialogCardBody focus', () => {
  const textDialog = base({ id: 7, kind: 'input', prompt: 'name?', text: true })
  const answerFor = (id: number) =>
    document.querySelector<HTMLInputElement>(`[data-dialog-id="${id}"] input`)!

  it('takes the caret on a compact head card', () => {
    renderBody(textDialog, 'compact', true)
    expect(document.activeElement).toBe(answerFor(7))
  })

  it('takes the caret in a compact head secret too', () => {
    const secretDialog = base({
      id: 8,
      kind: 'secret',
      prompt: 'API key?',
      text: true,
      secret: true,
    })
    renderBody(secretDialog, 'compact', true)
    expect(document.activeElement).toBe(answerFor(8))
  })

  it('takes the caret on a touch head secret screen', () => {
    const secretDialog = base({
      id: 9,
      kind: 'secret',
      prompt: 'API key?',
      text: true,
      secret: true,
    })
    renderBody(secretDialog, 'touch', true)
    expect(document.activeElement).toBe(answerFor(9))
  })

  it('leaves a touch head card unfocused', () => {
    renderBody(textDialog, 'touch', true)
    expect(document.activeElement).toBe(document.body)
  })

  it('leaves stacked and background cards unfocused', () => {
    renderBody(textDialog, 'compact')
    expect(document.activeElement).toBe(document.body)
  })

  it('never takes the caret on touch', () => {
    renderBody(textDialog, 'touch')
    expect(document.activeElement).toBe(document.body)
  })
})

// A permit card's digit keys answer its options even though a note input sits
// beside them: the note never takes the caret at mount, so pressing 1 resolves
// the first choice with no typed text riding it (dialogKeys.ts stands down
// only once the user focuses an input themselves).
describe('DialogCardBody permit digits', () => {
  const permitDialog = base({
    kind: 'decision',
    prompt: 'Allow `rm` tool call?',
    options: ['Allow', 'Allow with note', 'Deny'],
  })

  function pressDigit(key: string): boolean {
    const ev = new KeyboardEvent('keydown', { key, cancelable: true })
    let prevented = false
    act(() => {
      window.dispatchEvent(ev)
      prevented = ev.defaultPrevented
    })
    return prevented
  }

  it('leaves the note unfocused so digits answer at once', () => {
    renderBody(permitDialog, 'compact', true)
    expect(document.activeElement).toBe(document.body)
  })

  it('claims no digits on a touch head card', () => {
    const bodies = stubFetch({ settled: false })
    renderBody(permitDialog, 'touch', true)

    expect(pressDigit('1')).toBe(false)
    expect(bodies).toHaveLength(0)
  })

  it('answers the first option with 1 and keeps the note empty', async () => {
    const bodies = stubFetch({ settled: false })
    const { onNoteIntent } = renderBody(permitDialog, 'compact', true)

    expect(pressDigit('1')).toBe(true) // claimed, so no workspace jump either
    await waitFor(() => expect(bodies.at(-1)).toEqual({ dialogId: 42, index: 0 }))
    expect(onNoteIntent).not.toHaveBeenCalled()
    expect(screen.getByPlaceholderText('Note for the agent (optional)')).toHaveValue('')
  })
})

// Permit cards hide "Allow with note" behind their own optional input in both
// arrangements: a typed note rides the Allow or Deny pick and records the
// pending intent that resolves the barrier's follow-up ask (decisionNote.ts).
describe('DialogCardBody permit note ride', () => {
  const permitDialog = base({
    kind: 'decision',
    prompt: 'Allow `rm` tool call?',
    options: ['Allow', 'Allow with note', 'Deny'],
  })

  const noteInput = () => screen.getByPlaceholderText('Note for the agent (optional)')

  it.each(layouts)('hides allow-with-note on %s cards', (layout) => {
    renderBody(permitDialog, layout)
    expect(screen.queryByRole('button', { name: 'Allow with note' })).not.toBeInTheDocument()
    expect(noteInput()).toBeInTheDocument()
  })

  it.each(layouts)('rides a typed note on the %s deny pick', async (layout) => {
    const bodies = stubFetch({ settled: false })
    const { onNoteIntent } = renderBody(permitDialog, layout)
    await userEvent.type(noteInput(), 'too risky')

    await userEvent.click(screen.getByRole('button', { name: 'Deny' }))
    expect(bodies.at(-1)).toEqual({ dialogId: 42, index: 2 })
    expect(onNoteIntent).toHaveBeenCalledWith(42, 'too risky', true)
  })

  it.each(layouts)('turns a %s allow pick into allow-with-note', async (layout) => {
    const bodies = stubFetch({ settled: false })
    const { onNoteIntent } = renderBody(permitDialog, layout)
    await userEvent.type(noteInput(), 'only inside build/')

    // the hidden allow-with-note choice answers, not plain allow
    await userEvent.click(screen.getByRole('button', { name: 'Allow' }))
    expect(bodies.at(-1)).toEqual({ dialogId: 42, index: 1 })
    expect(onNoteIntent).toHaveBeenCalledWith(42, 'only inside build/', false)
  })

  it.each(layouts)('answers a %s plain allow without an intent', async (layout) => {
    const bodies = stubFetch({ settled: false })
    const { onNoteIntent } = renderBody(permitDialog, layout)

    await userEvent.click(screen.getByRole('button', { name: 'Allow' }))
    expect(bodies.at(-1)).toEqual({ dialogId: 42, index: 0 })
    expect(onNoteIntent).not.toHaveBeenCalled()
  })
})

// Durable names and asserted failures: the optional note input keeps a real
// accessible name in both arrangements, and a refused resolve reads as an
// alert instead of silent text.
describe('DialogCardBody names and alerts', () => {
  const permitDialog = base({
    kind: 'decision',
    prompt: 'Allow `rm` tool call?',
    options: ['Allow', 'Allow with note', 'Deny'],
  })

  it.each(layouts)('names the %s note input', (layout) => {
    renderBody(permitDialog, layout)

    const note = screen.getByRole('textbox', { name: 'Note for the agent (optional)' })
    expect(note).toHaveAttribute('placeholder', 'Note for the agent (optional)')
  })

  it.each(layouts)('announces a %s resolve refusal as an alert', async (layout) => {
    stubErrorResponse()
    const { onAnswerOutcome } = renderBody(base({ options: ['allow', 'deny'] }), layout)

    await userEvent.click(screen.getByRole('button', { name: 'deny' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('mid-run fault')
    // the refusal reports so the surface releases its optimistic claim
    expect(onAnswerOutcome).toHaveBeenCalledWith(42, false)
  })

  it('announces a touch secret refusal as an alert', async () => {
    stubErrorResponse()
    renderBody(base({ text: true, secret: true }), 'touch')

    await userEvent.type(screen.getByLabelText('Secret answer'), 's3cret')
    await userEvent.click(screen.getByRole('button', { name: 'Answer' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('mid-run fault')
  })
})

// Read-only mode: an ended run leaves its ask behind with no way to answer,
// so the card keeps the prompt and the offered choices as context and renders
// no control in either arrangement.
describe('DialogCardBody read-only', () => {
  function renderEnded(dialog: InteractionPending, layout: 'compact' | 'touch') {
    return render(
      <DialogCardBody
        dialog={dialog}
        sessionId="01S"
        layout={layout}
        readOnly
        onAnsweredLocally={vi.fn()}
        onAnswerOutcome={vi.fn()}
        onNoteIntent={vi.fn()}
      />,
    )
  }

  it('lists the offered choices as plain labels', () => {
    renderEnded(base({ options: ['allow', 'deny'], subject: 'write access' }), 'compact')

    const card = screen.getByText('Proceed?').closest('.dialog-card')!
    expect(card).toHaveClass('ended')
    expect(screen.getByText('write access')).toBeInTheDocument()
    for (const label of ['allow', 'deny']) {
      expect(screen.getByText(label).closest('li')).not.toBeNull()
    }
    expect(screen.getByText('Unanswered when the session ended.')).toBeInTheDocument()
    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
  })

  it('renders the same inert card on touch, secrets included', () => {
    renderEnded(base({ kind: 'secret', prompt: 'API key?', text: true, secret: true }), 'touch')

    expect(screen.getByText('API key?')).toBeInTheDocument()
    expect(screen.queryByLabelText('Secret answer')).not.toBeInTheDocument()
    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(document.activeElement).toBe(document.body) // no control steals the caret
  })

  it('renders a bare ask without options as prompt alone', () => {
    renderEnded(base({ kind: 'input', prompt: 'name?', text: true }), 'compact')

    expect(screen.getByText('name?')).toBeInTheDocument()
    expect(document.querySelector('.dialog-options-ended')).toBeNull()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })
})

// Text drafts ride the resolve outcome: a refusal keeps the typed text for
// another try, a landed answer clears it. Secrets clear at send whatever the
// outcome, they never retain.
describe('DialogCardBody text draft retention', () => {
  const textDialog = base({ id: 7, kind: 'input', prompt: 'name?', text: true })
  const secretDialog = base({ id: 7, kind: 'secret', prompt: 'API key?', text: true, secret: true })

  function stubRefusal() {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({ error: 'busy', message: 'turn owns the loop' }, { status: 409 }),
      ),
    )
  }

  it.each(layouts)('keeps a refused %s text draft standing', async (layout) => {
    stubRefusal()
    renderBody(textDialog, layout)

    const input = screen.getByLabelText('Dialog answer')
    await userEvent.type(input, 'my answer')
    await userEvent.click(screen.getByRole('button', { name: 'Answer' }))

    expect(screen.getByText('turn owns the loop')).toBeInTheDocument()
    expect(input).toHaveValue('my answer')
  })

  it.each(layouts)('clears a landed %s text draft', async (layout) => {
    stubFetch({ settled: false })
    renderBody(textDialog, layout)

    const input = screen.getByLabelText('Dialog answer')
    await userEvent.type(input, 'my answer')
    await userEvent.click(screen.getByRole('button', { name: 'Answer' }))

    await waitFor(() => expect(input).toHaveValue(''))
  })

  it.each(layouts)('clears a refused %s secret at send', async (layout) => {
    stubRefusal()
    renderBody(secretDialog, layout)

    const input = screen.getByLabelText('Secret answer')
    await userEvent.type(input, 's3cret')
    await userEvent.click(screen.getByRole('button', { name: 'Answer' }))

    expect(screen.getByText('turn owns the loop')).toBeInTheDocument()
    expect(input).toHaveValue('')
  })
})

// Secrets never echo: compact cards mask an inline answer, touch takes over a
// dedicated screen with show and hide.
describe('DialogCardBody secrets', () => {
  const secret = base({ kind: 'secret', prompt: 'API key?', text: true, secret: true })

  it('masks the answer inline on compact cards', async () => {
    const bodies = stubFetch({ settled: false })
    renderBody(secret, 'compact')

    const input = screen.getByLabelText('Secret answer')
    expect(input).toHaveAttribute('type', 'password')
    await userEvent.type(input, 's3cret')
    await userEvent.click(screen.getByRole('button', { name: 'Answer' }))
    expect(bodies.at(-1)).toEqual({ dialogId: 42, text: 's3cret' })
  })

  it.each(layouts)('keeps a %s secret retyping while an answer is in flight', async (layout) => {
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        if (init?.body) bodies.push(JSON.parse(String(init.body)))
        await held
        return Response.json({ settled: false })
      }),
    )
    renderBody(secret, layout)
    const input = screen.getByLabelText('Secret answer')

    const user = userEvent.setup()
    await user.type(input, 'first')
    await user.click(screen.getByRole('button', { name: 'Answer' }))
    expect(bodies).toEqual([{ dialogId: 42, text: 'first' }])

    await user.type(input, 'second')
    // Enter repeats submit past the disabled answer button
    fireEvent.submit(input.closest('form')!)
    expect(bodies).toEqual([{ dialogId: 42, text: 'first' }])
    expect(input).toHaveValue('second')

    await act(async () => release())
  })

  it('takes over a dedicated screen on touch with show and hide', async () => {
    const bodies = stubFetch({ settled: false })
    renderBody(secret, 'touch')

    const input = screen.getByLabelText('Secret answer')
    expect(input.closest('.secret-screen')).not.toBeNull()
    await userEvent.type(input, 's3cret')

    await userEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(input).toHaveAttribute('type', 'text')
    await userEvent.click(screen.getByRole('button', { name: 'Hide' }))
    expect(input).toHaveAttribute('type', 'password')

    await userEvent.click(screen.getByRole('button', { name: 'Answer' }))
    expect(bodies.at(-1)).toEqual({ dialogId: 42, text: 's3cret' })
  })
})
