import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { CompletionMenu } from './CompletionMenu'

const PATHS = [
  { path: 'src/', dir: true, label: 'src' },
  { path: 'README.md', dir: false, label: 'README.md' },
]

const COMMANDS = [
  { name: 'model', description: 'switch the model', args: '', group: '' },
  { name: 'think', description: 'set the thinking level', args: '', group: '' },
]

describe('CompletionMenu', () => {
  it('renders path rows with the highlighted one marked', () => {
    const anchorRef = createRef<HTMLButtonElement>()
    render(
      <button type="button" ref={anchorRef}>
        anchor
      </button>,
    )
    render(
      <CompletionMenu
        anchorRef={anchorRef}
        popoverClassName="at-pop"
        label="Path suggestions"
        highlight={1}
        onClose={() => {}}
        onHover={() => {}}
        onAccept={() => {}}
        kind="paths"
        entries={PATHS}
      />,
    )
    const rows = screen.getAllByRole('option')
    expect(rows.map((r) => r.textContent)).toEqual(['src/', 'README.md'])
    expect(rows[0].getAttribute('aria-selected')).toBe('false')
    expect(rows[1].getAttribute('aria-selected')).toBe('true')
  })

  it('renders command rows with name and description', () => {
    const anchorRef = createRef<HTMLButtonElement>()
    render(
      <button type="button" ref={anchorRef}>
        anchor
      </button>,
    )
    render(
      <CompletionMenu
        anchorRef={anchorRef}
        popoverClassName="at-pop"
        label="Commands"
        highlight={0}
        onClose={() => {}}
        onHover={() => {}}
        onAccept={() => {}}
        kind="commands"
        entries={COMMANDS}
      />,
    )
    expect(screen.getByText('/model')).toBeInTheDocument()
    expect(screen.getByText('switch the model')).toBeInTheDocument()
  })

  it('accepts through a click and hovers through the pointer', async () => {
    const onAccept = vi.fn()
    const onHover = vi.fn()
    const anchorRef = createRef<HTMLButtonElement>()
    render(
      <button type="button" ref={anchorRef}>
        anchor
      </button>,
    )
    render(
      <CompletionMenu
        anchorRef={anchorRef}
        popoverClassName="at-pop"
        label="Path suggestions"
        highlight={0}
        onClose={() => {}}
        onHover={onHover}
        onAccept={onAccept}
        kind="paths"
        entries={PATHS}
      />,
    )
    const user = userEvent.setup()
    await user.hover(screen.getByRole('option', { name: 'README.md' }))
    expect(onHover).toHaveBeenCalledWith(1)
    await user.click(screen.getByRole('option', { name: 'README.md' }))
    expect(onAccept).toHaveBeenCalledWith(1)
  })
})
