import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { JobFormShell } from './JobFormShell'

describe('JobFormShell', () => {
  it('renders the scroll body and the action footer', () => {
    render(
      <JobFormShell
        label="Edit job"
        saving={false}
        onClose={() => {}}
        submitLabel="Save"
        submitDisabled={false}
        onSubmit={() => {}}
      >
        <input aria-label="Name" />
      </JobFormShell>,
    )
    expect(screen.getByRole('dialog', { name: 'Edit job' })).toBeInTheDocument()
    expect(screen.getByLabelText('Name')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
  })

  it('submits through the form', async () => {
    const onSubmit = vi.fn()
    const onClose = vi.fn()
    render(
      <JobFormShell
        label="Edit job"
        saving={false}
        onClose={onClose}
        submitLabel="Save"
        submitDisabled={false}
        onSubmit={onSubmit}
      >
        <input aria-label="Name" />
      </JobFormShell>,
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('disables the submit and the cancel while saving', () => {
    const onClose = vi.fn()
    render(
      <JobFormShell
        label="Edit job"
        saving
        onClose={onClose}
        submitLabel="Save"
        submitDisabled
        onSubmit={() => {}}
      >
        <input aria-label="Name" />
      </JobFormShell>,
    )
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  })

  it("renders the footer's leading slot", () => {
    render(
      <JobFormShell
        label="Edit job"
        saving={false}
        onClose={() => {}}
        beforeActions={<button type="button">Delete</button>}
        submitLabel="Save"
        submitDisabled={false}
        onSubmit={() => {}}
      >
        <input aria-label="Name" />
      </JobFormShell>,
    )
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument()
  })
})
