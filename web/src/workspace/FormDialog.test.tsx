import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { FormDialog } from './FormDialog'

describe('FormDialog', () => {
  it('stands its close down while a submit is in flight', async () => {
    const onClose = vi.fn()
    const { rerender } = render(
      <FormDialog label="d" saving onClose={() => onClose()}>
        <input />
      </FormDialog>,
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /close/i }))
    expect(onClose).not.toHaveBeenCalled()
    rerender(
      <FormDialog label="d" saving={false} onClose={onClose}>
        <input />
      </FormDialog>,
    )
    await user.click(screen.getByRole('button', { name: /close/i }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
