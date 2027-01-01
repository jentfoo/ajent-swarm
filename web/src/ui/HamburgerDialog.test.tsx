import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { HamburgerDialog } from './HamburgerDialog'

describe('HamburgerDialog', () => {
  it('keeps its children behind the trigger', () => {
    render(
      <HamburgerDialog label="Session settings">
        <button type="button">Rename</button>
      </HamburgerDialog>,
    )
    expect(screen.getByRole('button', { name: 'Session settings' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('opens its children in a centered modal', async () => {
    render(
      <HamburgerDialog label="Session settings" title="Open settings">
        <button type="button">Rename</button>
      </HamburgerDialog>,
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Session settings' }))
    expect(screen.getByRole('dialog', { name: 'Session settings' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rename' })).toBeInTheDocument()
  })

  it('closes through the visible close', async () => {
    render(
      <HamburgerDialog label="Session settings">
        <button type="button">Rename</button>
      </HamburgerDialog>,
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Session settings' }))
    await user.click(screen.getByRole('button', { name: /close/i }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
