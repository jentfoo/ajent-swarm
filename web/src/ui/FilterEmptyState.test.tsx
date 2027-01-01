import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { FilterEmptyState } from './FilterEmptyState'

describe('FilterEmptyState', () => {
  it('names the query that emptied the view', () => {
    render(<FilterEmptyState noun="jobs" query=" ni " onClear={() => {}} />)
    expect(screen.getByText(/No jobs match “ni”\./)).toBeInTheDocument()
  })

  it('falls back to the state filter copy on a bare empty roster', () => {
    render(<FilterEmptyState noun="jobs" emptyCopy="No jobs yet." query="" onClear={() => {}} />)
    expect(screen.getByText('No jobs yet.')).toBeInTheDocument()
  })

  it('clears through the button', async () => {
    const onClear = vi.fn()
    render(<FilterEmptyState noun="jobs" query="ni" onClear={onClear} />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(onClear).toHaveBeenCalledTimes(1)
  })
})
