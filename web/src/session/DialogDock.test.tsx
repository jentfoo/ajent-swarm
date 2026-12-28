import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DialogDock } from './DialogDock'
import { coarseImport } from '../test/matchMedia'
import type { InteractionPending } from '../api/types'
import type { DialogOutcome } from '../state/eventApplier'

// The card variant maps off the shape flags, never on kind: options answer by
// index, multi answers indexes with an empty confirm allowed, text carries a
// chat toggle when offered, secrets mask input, cancel exists everywhere.

const base = (overrides: Partial<InteractionPending>): InteractionPending => ({
  id: 42,
  kind: 'pick',
  prompt: 'Proceed?',
  ...overrides,
})

const noop = () => {}

// the announcement region exists with or without the dock's section, so it
// comes off the container rather than a label query
const region = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[aria-live="polite"]')!

// renderDock mounts one dock shape, autoFocusDialogs false stands in for a
// background pane. Returns the view so a case can rerender the stack.
function renderDock(dialogs: InteractionPending[], autoFocusDialogs?: boolean) {
  return render(
    <DialogDock
      sessionId="01S"
      dialogs={dialogs}
      outcomes={[]}
      autoFocusDialogs={autoFocusDialogs}
      onAnsweredLocally={noop}
      onAnswerOutcome={noop}
      onOutcomeDismissed={noop}
    />,
  )
}

function dock(dialogs: InteractionPending[], outcomes: DialogOutcome[] = []) {
  const onAnsweredLocally = vi.fn()
  const onAnswerOutcome = vi.fn()
  const onOutcomeDismissed = vi.fn()
  render(
    <DialogDock
      sessionId="01S"
      dialogs={dialogs}
      outcomes={outcomes}
      onAnsweredLocally={onAnsweredLocally}
      onAnswerOutcome={onAnswerOutcome}
      onOutcomeDismissed={onOutcomeDismissed}
    />,
  )
  return { onAnsweredLocally, onAnswerOutcome, onOutcomeDismissed }
}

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

describe('DialogDock shape mapping', () => {
  it.each([
    ['button list for options', base({ options: ['allow', 'deny'] }), 'allow'],
    ['checkboxes plus confirm for multi', base({ options: ['a', 'b'], multi: true }), 'Confirm'],
    ['text input with chat toggle', base({ text: true, chat: true }), 'reply in my own words'],
    ['masked input for secrets', base({ text: true, secret: true }), 'Answer'],
  ])('renders %s', (_name, dialog, label) => {
    dock([dialog])
    expect(screen.getByText(dialog.prompt)).toBeInTheDocument()
    if (dialog.multi) {
      expect(screen.getAllByRole('checkbox')).toHaveLength(2)
    }
    expect(screen.getByText(label)).toBeInTheDocument()
    // cancel exists on every variant
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
  })

  it('answers a single option by index', async () => {
    const user = userEvent.setup()
    const bodies = stubFetch({ settled: false })
    dock([base({ options: ['allow', 'deny'] })])
    await user.click(screen.getByRole('button', { name: 'deny' }))
    expect(bodies.at(-1)).toEqual({ dialogId: 42, index: 1 })
  })

  it('confirms multi answers by indexes, empty included', async () => {
    const user = userEvent.setup()
    const bodies = stubFetch({ settled: false })
    dock([base({ options: ['a', 'b'], multi: true })])
    await user.click(screen.getAllByRole('checkbox')[1]!)
    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(bodies.at(-1)).toEqual({ dialogId: 42, indexes: [1] })

    // confirming with nothing picked is a valid empty list
    const { unmount } = render(
      <DialogDock
        sessionId="01S"
        dialogs={[base({ id: 43, options: ['a', 'b'], multi: true })]}
        outcomes={[]}
        onAnsweredLocally={() => {}}
        onAnswerOutcome={() => {}}
        onOutcomeDismissed={() => {}}
      />,
    )
    const cards = screen.getAllByText('Proceed?')
    const secondCard = cards[1]!.closest<HTMLElement>('.dialog-card')!
    await user.click(within(secondCard).getByRole('button', { name: 'Confirm' }))
    expect(bodies.at(-1)).toEqual({ dialogId: 43, indexes: [] })
    unmount()
  })

  it('marks a chat answer when the toggle is on', async () => {
    const user = userEvent.setup()
    const bodies = stubFetch({ settled: false })
    dock([base({ text: true, chat: true })])
    await user.type(screen.getByRole('textbox'), 'my own words')
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: /Answer/ }))
    expect(bodies.at(-1)).toEqual({ dialogId: 42, text: 'my own words', chat: true })
  })

  it('masks secret answers', async () => {
    const user = userEvent.setup()
    const bodies = stubFetch({ settled: false })
    dock([base({ text: true, secret: true })])
    const input = screen.getByDisplayValue('')
    expect(input).toHaveAttribute('type', 'password')
    await user.type(input, 's3cret')
    await user.click(screen.getByRole('button', { name: 'Answer' }))
    expect(bodies.at(-1)).toEqual({ dialogId: 42, text: 's3cret' })
  })

  it('cancels by id from every shape', async () => {
    const user = userEvent.setup()
    const bodies = stubFetch({ settled: false })
    dock([base({ options: ['a'] }), base({ id: 43, text: true })])
    await user.click(screen.getAllByRole('button', { name: 'Cancel' })[0]!)
    expect(bodies.at(-1)).toEqual({ dialogId: 42, cancel: true })
  })

  it('treats a settled refusal as benign', async () => {
    const user = userEvent.setup()
    // 409 with the wire's settled code: the first answer already won
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({ error: 'settled', message: 'first answer won' }, { status: 409 }),
      ),
    )
    const { onAnswerOutcome } = dock([base({ options: ['a'] })])
    await user.click(screen.getByRole('button', { name: 'a' }))
    // no error surfaced: the outcome is a resolved state, never an error
    expect(screen.queryByText(/settled|failed|Resolve failed/i)).not.toBeInTheDocument()
    // the settled answer reports as landed, so attention may settle on it
    await vi.waitFor(() => expect(onAnswerOutcome).toHaveBeenCalledWith(42, true))
  })

  it('reports a refused answer so the surface can release its claim', async () => {
    const user = userEvent.setup()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({ error: 'busy', message: 'turn owns the loop' }, { status: 409 }),
      ),
    )
    const { onAnsweredLocally, onAnswerOutcome } = dock([base({ options: ['a'] })])
    await user.click(screen.getByRole('button', { name: 'a' }))

    // ownership claimed at submit, released by the refused outcome
    expect(onAnsweredLocally).toHaveBeenCalledWith(42)
    await vi.waitFor(() => expect(onAnswerOutcome).toHaveBeenCalledWith(42, false))
  })

  it('shows outcomes answered elsewhere as resolved states', () => {
    dock([], [{ id: 9, answered: true, cancelled: false, index: 1 }])
    const chip = screen.getByText('Dialog answered')
    // the terse line keeps its detail one hover away: which dialog and the pick
    expect(chip).toHaveAttribute('title', 'Dialog 9 answered elsewhere — answered: option 2')

    const { unmount } = render(
      <DialogDock
        sessionId="01S"
        dialogs={[]}
        outcomes={[{ id: 10, answered: false, cancelled: true }]}
        onAnsweredLocally={() => {}}
        onAnswerOutcome={() => {}}
        onOutcomeDismissed={() => {}}
      />,
    )
    expect(screen.getByText('Dialog cancelled')).toBeInTheDocument()
    unmount()
  })

  it('dismisses an outcome on click and never re-renders it', async () => {
    const user = userEvent.setup()
    const { onOutcomeDismissed } = dock([], [{ id: 9, answered: true, cancelled: false, index: 1 }])
    await user.click(screen.getByText('Dialog answered'))
    expect(onOutcomeDismissed).toHaveBeenCalledWith(9)
  })

  it('auto-dismisses an outcome after a moment', async () => {
    vi.useFakeTimers()
    try {
      const { onOutcomeDismissed } = dock([], [{ id: 11, cancelled: true, answered: false }])
      expect(screen.getByText('Dialog cancelled')).toBeInTheDocument()

      await act(() => vi.advanceTimersByTimeAsync(4_000))
      expect(onOutcomeDismissed).toHaveBeenCalledWith(11)
    } finally {
      vi.useRealTimers() // later async tests need the real clock back
    }
  })

  it('lists several open dialogs oldest first', () => {
    dock([base({ id: 7, prompt: 'first question' }), base({ id: 8, prompt: 'second question' })])
    const first = screen.getByText('first question')
    const second = screen.getByText('second question')
    // document order is the oldest-first dock order
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

// The permit note flow: "Allow with note" is hidden behind the card's own
// input, a typed note riding Allow or Deny and recording an intent that
// resolves the barrier's follow-up ask (typed text as the note, empty deny
// cancels it) without ever rendering. Without an intent the ask renders for
// hand answering.
describe('DialogDock permit note flow', () => {
  const permitDialog = (id: number): InteractionPending => ({
    id,
    kind: 'decision',
    prompt: 'Allow `rm` tool call?',
    options: ['Allow', 'Allow with note', 'Deny'],
  })

  const followUpAsk = (id: number, prompt: string): InteractionPending => ({
    id,
    kind: 'ask',
    prompt,
    text: true,
  })

  function permitDock(dialogs: InteractionPending[]) {
    const onAnsweredLocally = vi.fn()
    const onAnswerOutcome = vi.fn()
    const view = render(
      <DialogDock
        sessionId="01S"
        dialogs={dialogs}
        outcomes={[]}
        onAnsweredLocally={onAnsweredLocally}
        onAnswerOutcome={onAnswerOutcome}
        onOutcomeDismissed={vi.fn()}
      />,
    )
    const rerenderWith = (next: InteractionPending[]) =>
      view.rerender(
        <DialogDock
          sessionId="01S"
          dialogs={next}
          outcomes={[]}
          onAnsweredLocally={onAnsweredLocally}
          onAnswerOutcome={onAnswerOutcome}
          onOutcomeDismissed={vi.fn()}
        />,
      )
    return { onAnsweredLocally, onAnswerOutcome, rerenderWith }
  }

  const noteInput = () => screen.getByPlaceholderText('Note for the agent (optional)')

  it('deny with empty note cancels the follow-up ask', async () => {
    const user = userEvent.setup()
    const bodies = stubFetch({ settled: false })
    const { onAnsweredLocally, rerenderWith } = permitDock([permitDialog(7)])
    await user.click(screen.getByRole('button', { name: 'Deny' }))
    expect(bodies[0]).toEqual({ dialogId: 7, index: 2 })

    // the follow-up ask arrives and the pending empty intent cancels it blind
    rerenderWith([followUpAsk(8, 'reason for denying')])
    await vi.waitFor(() => {
      expect(bodies[1]).toEqual({ dialogId: 8, cancel: true })
      expect(onAnsweredLocally).toHaveBeenCalledWith(8)
    })
    // suppressed while the auto-answer round trip lands, so nothing flashes
    expect(screen.queryByText('reason for denying')).not.toBeInTheDocument()
  })

  it('deny with typed note submits the reason', async () => {
    const user = userEvent.setup()
    const bodies = stubFetch({ settled: false })
    const { rerenderWith } = permitDock([permitDialog(7)])
    await user.type(noteInput(), 'too risky')
    await user.click(screen.getByRole('button', { name: 'Deny' }))
    expect(bodies[0]).toEqual({ dialogId: 7, index: 2 })

    rerenderWith([followUpAsk(8, 'reason for denying')])
    await vi.waitFor(() => expect(bodies[1]).toEqual({ dialogId: 8, text: 'too risky' }))
    expect(screen.queryByText('reason for denying')).not.toBeInTheDocument()
  })

  it('allow-with-note button is hidden', () => {
    permitDock([permitDialog(7)])
    expect(screen.queryByRole('button', { name: 'Allow with note' })).not.toBeInTheDocument()
  })

  it('typed note rides allow as allow-with-note', async () => {
    const user = userEvent.setup()
    const bodies = stubFetch({ settled: false })
    const { rerenderWith } = permitDock([permitDialog(7)])
    await user.type(noteInput(), 'only inside build/')
    await user.click(screen.getByRole('button', { name: 'Allow' }))
    // the hidden allow-with-note choice answers, not plain allow
    expect(bodies[0]).toEqual({ dialogId: 7, index: 1 })

    rerenderWith([followUpAsk(8, 'note for allowing')])
    await vi.waitFor(() => {
      expect(bodies[1]).toEqual({ dialogId: 8, text: 'only inside build/' })
      expect(screen.queryByText('note for allowing')).not.toBeInTheDocument()
    })
  })

  it('session allow ignores a typed note', async () => {
    const user = userEvent.setup()
    const bodies = stubFetch({ settled: false })
    const { rerenderWith } = permitDock([
      {
        ...permitDialog(7),
        options: ['Allow', 'Allow with note', 'Allow `rm` for session', 'Deny'],
      },
    ])
    await user.type(noteInput(), 'one off')
    await user.click(screen.getByRole('button', { name: 'Allow `rm` for session' }))
    expect(bodies[0]).toEqual({ dialogId: 7, index: 2 })

    rerenderWith([followUpAsk(8, 'note for allowing')])
    await act(async () => {}) // flush any wrongly scheduled auto-answer
    expect(bodies).toHaveLength(1)
    // no intent pending: the ask renders for hand answering
    expect(screen.getByText('note for allowing')).toBeInTheDocument()
  })

  it('plain allow never creates an intent', async () => {
    const user = userEvent.setup()
    const bodies = stubFetch({ settled: false })
    const { rerenderWith } = permitDock([permitDialog(7)])
    await user.click(screen.getByRole('button', { name: 'Allow' }))
    expect(bodies[0]).toEqual({ dialogId: 7, index: 0 })

    rerenderWith([followUpAsk(8, 'note for allowing')])
    await act(async () => {}) // flush any wrongly scheduled auto-answer
    expect(bodies).toHaveLength(1)
    // no intent pending: the ask renders for hand answering
    expect(screen.getByText('note for allowing')).toBeInTheDocument()
  })

  it('ask renders by hand without a pending intent', async () => {
    const bodies = stubFetch({ settled: false })
    permitDock([followUpAsk(8, 'reason for denying')])
    await act(async () => {}) // flush any wrongly scheduled auto-answer
    expect(screen.getByText('reason for denying')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Answer' })).toBeDisabled()
    expect(bodies).toHaveLength(0)
  })

  it('marks the auto-answer owned before its post lands', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        if (init?.body) bodies.push(JSON.parse(String(init.body)))
        if (bodies.length === 1) return Response.json({ settled: false })
        await held
        return Response.json({ settled: false })
      }),
    )
    const { onAnsweredLocally, onAnswerOutcome, rerenderWith } = permitDock([permitDialog(7)])
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Deny' }))
    rerenderWith([followUpAsk(8, 'reason for denying')])

    // ownership leads the response, so the ask's settled frame arriving over
    // the stream first still reads as this surface's own answer
    await vi.waitFor(() => expect(bodies[1]).toEqual({ dialogId: 8, cancel: true }))
    expect(onAnsweredLocally).toHaveBeenCalledWith(8)
    expect(screen.queryByText('reason for denying')).not.toBeInTheDocument()
    // the ask's outcome waits for its response, so attention never settles early
    expect(onAnswerOutcome).not.toHaveBeenCalledWith(8, expect.anything())

    await act(async () => release())
    expect(onAnswerOutcome).toHaveBeenCalledWith(8, true)
  })

  it('failed auto-answer falls back to hand answering', async () => {
    const user = userEvent.setup()
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        if (init?.body) bodies.push(JSON.parse(String(init.body)))
        if (bodies.length === 1) return Response.json({ settled: false })
        return Response.json({ error: 'unexpected', message: 'mid-run fault' }, { status: 500 })
      }),
    )
    const { onAnswerOutcome, rerenderWith } = permitDock([permitDialog(7)])
    await user.click(screen.getByRole('button', { name: 'Deny' }))
    expect(bodies[0]).toEqual({ dialogId: 7, index: 2 })

    rerenderWith([followUpAsk(8, 'reason for denying')])
    await vi.waitFor(() => expect(bodies).toHaveLength(2))
    // the refused auto-answer reports so the ask's optimistic claim releases
    await vi.waitFor(() => expect(onAnswerOutcome).toHaveBeenCalledWith(8, false))
    // the intent is spent, the ask renders for hand answering instead of vanishing
    expect(await screen.findByText('reason for denying')).toBeInTheDocument()
  })

  it('auto-answer settled elsewhere stays benign', async () => {
    const user = userEvent.setup()
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        if (init?.body) bodies.push(JSON.parse(String(init.body)))
        if (bodies.length === 1) return Response.json({ settled: false })
        return Response.json({ error: 'settled', message: 'first answer won' }, { status: 409 })
      }),
    )
    const { onAnsweredLocally, onAnswerOutcome, rerenderWith } = permitDock([permitDialog(7)])
    await user.click(screen.getByRole('button', { name: 'Deny' }))
    rerenderWith([followUpAsk(8, 'reason for denying')])
    await vi.waitFor(() => expect(bodies).toHaveLength(2))
    await act(async () => {}) // let the benign settle land
    // no error surfaced, and the settled event owns the ask's exit
    expect(screen.queryByText(/settled|failed|Resolve failed/i)).not.toBeInTheDocument()
    expect(screen.queryByText('reason for denying')).not.toBeInTheDocument()
    expect(onAnsweredLocally).toHaveBeenCalledWith(8)
    // the benign settle reports as landed, attention may settle on it
    expect(onAnswerOutcome).toHaveBeenCalledWith(8, true)
  })

  it('stale intent leaves the ask to hand answering', async () => {
    vi.useFakeTimers()
    try {
      const bodies = stubFetch({ settled: false })
      const { rerenderWith } = permitDock([permitDialog(7)])
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Deny' }))
      })
      expect(bodies[0]).toEqual({ dialogId: 7, index: 2 })

      await act(async () => {
        vi.advanceTimersByTime(10_000) // the intent's clear timer fires
      })
      rerenderWith([followUpAsk(8, 'reason for denying')])
      await act(async () => {})
      expect(bodies).toHaveLength(1)
      expect(screen.getByText('reason for denying')).toBeInTheDocument()
    } finally {
      vi.useRealTimers() // never leak the fake clock into later tests
    }
  })
})

// Digit badges: only the head card answers digits (dialogKeys.ts), so only
// its options name them, visually through an aria-hidden badge and via
// aria-keyshortcuts while the accessible name stays the label alone.

describe('DialogDock answer input labels', () => {
  it('names the masked secret answer', () => {
    dock([base({ text: true, secret: true })])

    expect(screen.getByLabelText('Secret answer')).toHaveAttribute('type', 'password')
  })

  it('names the free-text answer through the shared body', () => {
    dock([base({ id: 43, kind: 'ask', prompt: 'reason?', text: true })])

    expect(screen.getByRole('textbox')).toHaveAttribute('aria-label', 'Dialog answer')
  })
})

describe('DialogDock option digit badges', () => {
  it('names each option with its position digit', () => {
    dock([base({ options: ['allow', 'deny'] })])

    const allow = screen.getByRole('button', { name: 'allow' })
    expect(allow).toHaveAttribute('aria-keyshortcuts', '1')
    expect(allow.querySelector('.dialog-digit')).toHaveTextContent('1')

    const deny = screen.getByRole('button', { name: 'deny' })
    expect(deny).toHaveAttribute('aria-keyshortcuts', '2')
  })

  it('stops naming digits past the bound range', () => {
    dock([base({ options: Array.from({ length: 10 }, (_, i) => `opt ${i + 1}`) })])

    expect(screen.getByRole('button', { name: 'opt 9' })).toHaveAttribute('aria-keyshortcuts', '9')
    const tenth = screen.getByRole('button', { name: 'opt 10' })
    expect(tenth).not.toHaveAttribute('aria-keyshortcuts')
    expect(tenth.querySelector('.dialog-digit')).toBeNull()
  })

  it('names only the focused dock head card', () => {
    renderDock([base({ id: 7, options: ['a'] }), base({ id: 8, prompt: 'second', options: ['b'] })])

    expect(screen.getByRole('button', { name: 'a' })).toHaveAttribute('aria-keyshortcuts', '1')
    const stacked = screen.getByRole('button', { name: 'b' })
    expect(stacked).not.toHaveAttribute('aria-keyshortcuts')
    expect(stacked.querySelector('.dialog-digit')).toBeNull()
  })

  it('leaves a background pane unnamed', () => {
    renderDock([base({ options: ['a'] })], false)
    expect(screen.getByRole('button', { name: 'a' })).not.toHaveAttribute('aria-keyshortcuts')
  })
})

// Digit answers: while the focused pane's head card answers by option index,
// 1..9 pick that option through the same resolve path as a click, and every
// other shape (inputs, multi lists, background panes) leaves the digits to
// the workspace jumps.
describe('DialogDock digit answers', () => {
  // labels clear of decisionNote's permit markers, so the card has no note input
  const optionsDialog = (id: number): InteractionPending => ({
    id,
    kind: 'pick',
    prompt: `question ${id}`,
    options: ['yes', 'no'],
  })
  const permitDialog = (id: number): InteractionPending => ({
    id,
    kind: 'decision',
    prompt: 'Allow `rm`?',
    options: ['Allow', 'Deny'],
  })

  // digit presses one key and flushes the answer round trip it starts
  async function digit(key: string, target: EventTarget = window): Promise<boolean> {
    const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    let prevented = false
    await act(async () => {
      target.dispatchEvent(ev)
      prevented = ev.defaultPrevented
    })
    return prevented
  }

  it('answers the head card option by digit', async () => {
    const bodies = stubFetch({ settled: false })
    renderDock([optionsDialog(7)])

    expect(await digit('2')).toBe(true)
    expect(bodies.at(-1)).toEqual({ dialogId: 7, index: 1 })
  })

  it('records the note intent a clicked deny would', async () => {
    const user = userEvent.setup()
    const bodies = stubFetch({ settled: false })
    const view = renderDock([permitDialog(7)])
    await user.type(screen.getByPlaceholderText('Note for the agent (optional)'), 'too risky')
    // the caret leaves the note, so the digits answer instead of typing
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()

    await digit('2') // Deny rides its note exactly like the button
    expect(bodies[0]).toEqual({ dialogId: 7, index: 1 })
    view.rerender(
      <DialogDock
        sessionId="01S"
        dialogs={[{ id: 8, kind: 'ask', prompt: 'reason for denying', text: true }]}
        outcomes={[]}
        onAnsweredLocally={noop}
        onAnswerOutcome={noop}
        onOutcomeDismissed={noop}
      />,
    )
    await vi.waitFor(() => expect(bodies[1]).toEqual({ dialogId: 8, text: 'too risky' }))
  })

  it('answers nothing past the option list', async () => {
    const bodies = stubFetch({ settled: false })
    renderDock([optionsDialog(7)])

    expect(await digit('5')).toBe(true) // claimed, so no pane jump either
    expect(bodies).toHaveLength(0)
  })

  it('answers by digit until a focused note holds the caret', async () => {
    const bodies = stubFetch({ settled: false })
    renderDock([permitDialog(7)])
    const note = screen.getByPlaceholderText('Note for the agent (optional)')

    // no autofocus: an untouched permit card answers by digit at once
    expect(document.activeElement).toBe(document.body)
    await digit('2')
    expect(bodies[0]).toEqual({ dialogId: 7, index: 1 })

    // a note the user focused keeps its digits for typing (dialogKeys.ts)
    note.focus()
    expect(await digit('2', note)).toBe(false)
  })

  it('never claims digits from a background pane', async () => {
    const bodies = stubFetch({ settled: false })
    renderDock([optionsDialog(7)], false)

    expect(await digit('2')).toBe(false) // the digit stays with the pane jumps
    expect(bodies).toHaveLength(0)
  })

  it('leaves multi and text shapes to their own controls', async () => {
    const bodies = stubFetch({ settled: false })
    renderDock([{ ...optionsDialog(7), multi: true }])
    expect(await digit('1')).toBe(false)

    renderDock([{ id: 8, kind: 'input', prompt: 'name?', text: true }])
    expect(await digit('1')).toBe(false)
    expect(bodies).toHaveLength(0)
  })

  it('hands the digits to the next head after one settles', async () => {
    const bodies = stubFetch({ settled: false })
    const view = renderDock([optionsDialog(7), { ...optionsDialog(8), prompt: 'second' }])

    await digit('1')
    expect(bodies.at(-1)).toEqual({ dialogId: 7, index: 0 })
    view.rerender(
      <DialogDock
        sessionId="01S"
        dialogs={[{ ...optionsDialog(8), prompt: 'second' }]}
        outcomes={[]}
        onAnsweredLocally={noop}
        onAnswerOutcome={noop}
        onOutcomeDismissed={noop}
      />,
    )

    await digit('2')
    expect(bodies.at(-1)).toEqual({ dialogId: 8, index: 1 })
  })
})

// Focus policy (dialog-focus-policy.md): autofocus belongs to the focused pane,
// and within a focused dock only the head card takes the caret, on mount. A
// text dialog exercises the rule, the secret variant shares the same path.
describe('DialogDock focus policy', () => {
  const textDialog = (id: number): InteractionPending => ({
    id,
    kind: 'input',
    prompt: `question ${id}`,
    text: true,
  })

  const answerFor = (id: number) =>
    document.querySelector<HTMLInputElement>(`[data-dialog-id="${id}"] input`)

  const secretDialog = (id: number): InteractionPending => ({
    id,
    kind: 'secret',
    prompt: `key ${id}?`,
    text: true,
    secret: true,
  })

  it('takes the caret on the head answer of a focused dock', () => {
    renderDock([textDialog(1)])
    expect(document.activeElement).toBe(answerFor(1))
  })

  it('renders an unfocused dock without taking focus', () => {
    renderDock([textDialog(1)], false)
    expect(document.activeElement).toBe(document.body)
  })

  it('autofocuses a head secret answer only when focused', () => {
    renderDock([{ ...textDialog(1), secret: true }])
    const input = answerFor(1)
    expect(input).toHaveAttribute('type', 'password')
    expect(document.activeElement).toBe(input)
  })

  it('autofocuses the head alone among stacked secrets', () => {
    renderDock([secretDialog(1), secretDialog(2)])
    expect(document.activeElement).toBe(answerFor(1))
  })

  it('never autofocuses secrets in an unfocused dock', () => {
    renderDock([{ ...textDialog(1), secret: true }], false)
    const input = answerFor(1)
    expect(input).toHaveAttribute('type', 'password')
    expect(document.activeElement).toBe(document.body)
  })

  it('mounts stacked cards behind the head without focus', () => {
    renderDock([textDialog(1), textDialog(2)])
    expect(document.activeElement).toBe(answerFor(1))
  })

  it('keeps later arrivals from stealing an in-progress answer', async () => {
    const user = userEvent.setup()
    const view = renderDock([textDialog(1)])
    const head = answerFor(1)
    await user.type(head!, 'mid-answer')

    // a second dialog joins the stack while the first answer is being typed
    view.rerender(
      <DialogDock
        sessionId="01S"
        dialogs={[textDialog(1), textDialog(2)]}
        outcomes={[]}
        onAnsweredLocally={noop}
        onAnswerOutcome={noop}
        onOutcomeDismissed={noop}
      />,
    )
    expect(answerFor(2)).not.toBeNull()
    expect(document.activeElement).toBe(head)
  })

  it('never promotes a stacked answer to the caret', () => {
    const view = renderDock([textDialog(1), textDialog(2)])
    // the head settles elsewhere, its neighbor was mounted unfocused and stays so
    view.rerender(
      <DialogDock
        sessionId="01S"
        dialogs={[textDialog(2)]}
        outcomes={[]}
        onAnsweredLocally={noop}
        onAnswerOutcome={noop}
        onOutcomeDismissed={noop}
      />,
    )
    expect(document.activeElement).toBe(document.body)
  })
})

// Arrival announcements: one sr-only polite region rides every surface,
// mounted empty like Notices so an arriving dialog mutates existing live-
// region content instead of inserting a region already carrying text.
describe('DialogDock arrival announcements', () => {
  function arrivalDock(dialogs: InteractionPending[]) {
    return render(
      <DialogDock
        sessionId="01S"
        dialogs={dialogs}
        outcomes={[]}
        onAnsweredLocally={noop}
        onAnswerOutcome={noop}
        onOutcomeDismissed={noop}
      />,
    )
  }

  it('keeps the region mounted while empty', () => {
    const { container } = arrivalDock([])

    expect(region(container)).toBeEmptyDOMElement()
  })

  it('announces first arrival politely', () => {
    const view = arrivalDock([])
    view.rerender(
      <DialogDock
        sessionId="01S"
        dialogs={[base({ prompt: 'Proceed?' })]}
        outcomes={[]}
        onAnsweredLocally={noop}
        onAnswerOutcome={noop}
        onOutcomeDismissed={noop}
      />,
    )

    expect(region(view.container)).toHaveAttribute('aria-live', 'polite')
    expect(region(view.container)).toHaveTextContent('A dialog needs an answer: Proceed?')
  })

  it('keeps stacked arrivals quiet', () => {
    const view = arrivalDock([base({ id: 7, prompt: 'first question' })])
    view.rerender(
      <DialogDock
        sessionId="01S"
        dialogs={[
          base({ id: 7, prompt: 'first question' }),
          base({ id: 8, prompt: 'second question' }),
        ]}
        outcomes={[]}
        onAnsweredLocally={noop}
        onAnswerOutcome={noop}
        onOutcomeDismissed={noop}
      />,
    )

    // the head never moved, so the line stands and nothing re-announces
    expect(region(view.container)).toHaveTextContent('A dialog needs an answer: first question')
  })

  it('names the next blocker after head settles', () => {
    const view = arrivalDock([
      base({ id: 7, prompt: 'first question' }),
      base({ id: 8, prompt: 'second question' }),
    ])
    view.rerender(
      <DialogDock
        sessionId="01S"
        dialogs={[base({ id: 8, prompt: 'second question' })]}
        outcomes={[]}
        onAnsweredLocally={noop}
        onAnswerOutcome={noop}
        onOutcomeDismissed={noop}
      />,
    )

    expect(region(view.container)).toHaveTextContent('A dialog needs an answer: second question')
  })

  it('outcome chips stay silent', () => {
    const view = arrivalDock([])
    view.rerender(
      <DialogDock
        sessionId="01S"
        dialogs={[]}
        outcomes={[{ id: 9, answered: true, cancelled: false, index: 0 }]}
        onAnsweredLocally={noop}
        onAnswerOutcome={noop}
        onOutcomeDismissed={noop}
      />,
    )

    // chips announce through their own role=status, never the arrival region
    expect(region(view.container)).toBeEmptyDOMElement()
  })
})

// Ended sessions keep their pending dialogs as inert context: no resolve can
// land anymore, so the cards render without answer controls, outcome chips
// keep their resolved rendering and the arrival region stays quiet.
describe('DialogDock ended sessions', () => {
  function endedDock(dialogs: InteractionPending[], outcomes: DialogOutcome[] = []) {
    return render(
      <DialogDock
        sessionId="01S"
        dialogs={dialogs}
        outcomes={outcomes}
        ended
        onAnsweredLocally={noop}
        onAnswerOutcome={noop}
        onOutcomeDismissed={noop}
      />,
    )
  }

  it('renders pending dialogs without any answer control', () => {
    endedDock([base({ options: ['allow', 'deny'] }), base({ id: 43, prompt: 'name?', text: true })])

    expect(screen.getByText('Proceed?')).toBeInTheDocument()
    expect(screen.getByText('name?')).toBeInTheDocument()
    expect(screen.getAllByText('Unanswered when the session ended.')).toHaveLength(2)
    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
  })

  it('never takes the caret from the composer', () => {
    endedDock([base({ text: true })])
    expect(document.activeElement).toBe(document.body)
  })

  it('keeps answered-elsewhere outcomes as resolved chips', () => {
    endedDock([], [{ id: 9, answered: true, cancelled: false, index: 1 }])
    expect(screen.getByText('Dialog answered')).toBeInTheDocument()
  })

  it('stays quiet in the arrival region', () => {
    const view = endedDock([base({ prompt: 'Allow write access?' })])
    // the ended banner speaks for the run, no answer is claimed
    expect(region(view.container)).toBeEmptyDOMElement()
  })

  it('flips a live stack to read-only when the run ends', () => {
    const view = render(
      <DialogDock
        sessionId="01S"
        dialogs={[base({ options: ['allow', 'deny'] })]}
        outcomes={[]}
        onAnsweredLocally={noop}
        onAnswerOutcome={noop}
        onOutcomeDismissed={noop}
      />,
    )
    expect(screen.getByRole('button', { name: 'allow' })).toBeInTheDocument()

    view.rerender(
      <DialogDock
        sessionId="01S"
        dialogs={[base({ options: ['allow', 'deny'] })]}
        outcomes={[]}
        ended
        onAnsweredLocally={noop}
        onAnswerOutcome={noop}
        onOutcomeDismissed={noop}
      />,
    )
    expect(screen.queryByRole('button', { name: 'allow' })).not.toBeInTheDocument()
    expect(screen.getByText('Proceed?')).toBeInTheDocument()
  })
})

// coarseDock re-imports the dock under the coarse-pointer stub, since the
// touch gate reads once at module scope: a wide tablet runs the desktop chrome
// on a coarse pointer, so the secret answer takes the shared press too.
async function coarseDock(): Promise<typeof DialogDock> {
  return (await coarseImport(() => import('./DialogDock'))).DialogDock
}

describe('DialogDock secret press', () => {
  // the desktop card's answer input carries no label, the card's id finds it
  const secretInput = () => document.querySelector<HTMLInputElement>('[data-dialog-id="42"] input')!

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('answers one tap with the keyboard up', async () => {
    const user = userEvent.setup()
    const bodies = stubFetch({ settled: false })
    const CoarseDock = await coarseDock()
    render(
      <CoarseDock
        sessionId="01S"
        dialogs={[base({ text: true, secret: true })]}
        outcomes={[]}
        onAnsweredLocally={noop}
        onAnswerOutcome={noop}
        onOutcomeDismissed={noop}
      />,
    )

    const input = secretInput()
    await user.type(input, 's3cret')
    await user.click(screen.getByRole('button', { name: 'Answer' }))

    expect(bodies).toEqual([{ dialogId: 42, text: 's3cret' }])
    // the press never moved focus, so the keyboard stays up
    expect(input).toHaveFocus()
  })

  it('dismisses the keyboard on an empty tap', async () => {
    const user = userEvent.setup()
    const fetchSpy = vi.fn(async () => Response.json({ settled: false }))
    vi.stubGlobal('fetch', fetchSpy)
    const CoarseDock = await coarseDock()
    render(
      <CoarseDock
        sessionId="01S"
        dialogs={[base({ text: true, secret: true })]}
        outcomes={[]}
        onAnsweredLocally={noop}
        onAnswerOutcome={noop}
        onOutcomeDismissed={noop}
      />,
    )

    const input = secretInput()
    expect(input).toHaveFocus() // the head card autofocuses its answer input

    const answer = screen.getByRole('button', { name: 'Answer' })
    expect(answer).toBeEnabled()
    expect(answer).toHaveClass('keyboard-dismiss')
    await user.click(answer)

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(input).not.toHaveFocus()
  })
})
