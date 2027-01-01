import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { ListToolbar } from './ListToolbar'

describe('ListToolbar', () => {
  it('filters through the shared filter box', async () => {
    const onChange = vi.fn()
    render(<ListToolbar label="Filter jobs" value="" onChange={onChange} />)
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Filter jobs'), 'ni')
    expect(onChange).toHaveBeenCalled()
  })

  it('reports the result count', () => {
    render(<ListToolbar label="Filter jobs" value="" onChange={() => {}} resultCount="3 of 9" />)
    expect(screen.getByText('3 of 9')).toBeInTheDocument()
  })

  it('renders the state select with its options', async () => {
    const onChange = vi.fn()
    render(
      <ListToolbar
        label="Filter jobs"
        value=""
        onChange={() => {}}
        state={{
          value: 'all',
          onChange,
          options: [
            { value: 'all', label: 'All' },
            { value: 'due', label: 'Due' },
          ],
        }}
      />,
    )
    const user = userEvent.setup()
    await user.selectOptions(screen.getByLabelText('Filter by state'), 'due')
    expect(onChange).toHaveBeenCalledWith('due')
  })

  it('renders trailing children beside the filters', () => {
    render(
      <ListToolbar label="Filter jobs" value="" onChange={() => {}}>
        <button type="button">New job</button>
      </ListToolbar>,
    )
    expect(screen.getByRole('button', { name: 'New job' })).toBeInTheDocument()
  })
})
