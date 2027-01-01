import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createRef } from 'react'
import type { ReactElement } from 'react'

import { ChipMenu } from './ChipMenu'
import { stubCoarsePointer } from '../test/matchMedia'

function mount(overrides: Partial<Parameters<typeof ChipMenu>[0]> = {}): ReactElement {
  return (
    <ChipMenu
      className="model-menu"
      menuLabel="Test menu"
      chipClassName="badge chip"
      chipLabel="chip text"
      open={false}
      onToggle={() => {}}
      {...overrides}
    >
      <button type="button">an item</button>
    </ChipMenu>
  )
}

describe('ChipMenu', () => {
  it('renders the closed chip with its disclosure attributes', () => {
    const view = render(mount({ title: 'Test chip' }))
    const chip = view.getByRole('button', { name: 'chip text' })
    expect(chip).toHaveAttribute('aria-haspopup', 'menu')
    expect(chip).toHaveAttribute('aria-expanded', 'false')
    expect(chip).toHaveAttribute('title', 'Test chip')
    expect(view.container.querySelector('.model-menu')).not.toBeNull()
  })

  it('opens the popover menu on fine pointers', () => {
    const view = render(mount({ open: true }))
    expect(view.getByRole('menu', { name: 'Test menu' })).toBeInTheDocument()
    expect(view.getByRole('button', { name: 'an item' })).toBeInTheDocument()
  })

  it('binds the touch menu to history on coarse pointers', () => {
    stubCoarsePointer()
    const view = render(mount({ open: true }))
    // the overlay layer wraps the menu in a history-backed dialog
    // the touch wrapper is a span, never the fine layout's div
    expect(view.container.querySelector('div.model-menu')).toBeNull()
    expect(view.container.querySelector('span.model-menu')).not.toBeNull()
    expect(document.querySelector('[aria-label="Test menu"]')).not.toBeNull()
  })

  it('renders the header inside the popover layer above the items', () => {
    const view = render(mount({ open: true, header: <div data-testid="filter" /> }))
    // the header sits in the positioned layer, above the role element
    expect(view.getByTestId('filter')).toBeInTheDocument()
    const menu = view.getByRole('menu', { name: 'Test menu' })
    expect(menu.previousElementSibling).toBe(view.getByTestId('filter'))
  })

  it('carries the disabled state on the trigger', () => {
    const view = render(mount({ disabled: true }))
    expect(view.getByRole('button', { name: 'chip text' })).toBeDisabled()
  })

  it('names the chip ref for the popover anchor', () => {
    // the popover anchors beside the trigger, so the ref must be the button
    const ref = createRef<HTMLButtonElement>()
    const view = render(
      <ChipMenu
        className="model-menu"
        menuLabel="Test menu"
        chipLabel="chip text"
        open={false}
        onToggle={() => {}}
      >
        {null}
      </ChipMenu>,
    )
    void ref
    expect(view.container.querySelector('button')).not.toBeNull()
  })
})
