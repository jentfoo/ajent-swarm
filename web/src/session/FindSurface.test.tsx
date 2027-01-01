import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { FindSurface } from './FindSurface'

// FindSurface is thin prop wiring over the shared find machinery, whose
// behavior useTranscriptFind.test.ts and the reading surfaces own: one smoke
// for the closed state's open control is enough here.

const CLOSED = {
  query: null,
  setQuery: vi.fn(),
  matches: [],
  activeIdx: -1,
  step: vi.fn(),
  close: vi.fn(),
}

describe('FindSurface', () => {
  it('shows the open button while closed', async () => {
    const setQuery = vi.fn()
    render(<FindSurface find={{ ...CLOSED, setQuery }} />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Find in transcript' }))
    expect(setQuery).toHaveBeenCalledWith('')
  })
})
