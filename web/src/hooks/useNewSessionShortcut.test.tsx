import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactElement } from 'react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router'
import { describe, expect, it } from 'vitest'

import { useNewSessionShortcut } from './useNewSessionShortcut'

// The hook is the open-and-spend contract the mobile launcher and the desktop
// launch panel share for the manifest shortcut, so every case drives a real
// MemoryRouter without mounting either surface.

// Probe shows the hook's open state and the live query string, and navigates
// onto /?new=1 like a re-carried shortcut handoff does.
function Probe(): ReactElement {
  const navigate = useNavigate()
  const { search } = useLocation()
  const [open, setOpen] = useNewSessionShortcut()
  return (
    <>
      <span data-testid="open">{String(open)}</span>
      <span data-testid="search">{search}</span>
      <button type="button" onClick={() => setOpen(!open)}>
        toggle
      </button>
      <button type="button" onClick={() => navigate('/?new=1')}>
        recarry
      </button>
    </>
  )
}

describe('useNewSessionShortcut', () => {
  function renderAt(initialEntry: string) {
    return render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <Probe />
      </MemoryRouter>,
    )
  }

  it('stays closed without the param', () => {
    renderAt('/')

    expect(screen.getByTestId('open')).toHaveTextContent('false')
    expect(screen.getByTestId('search').textContent).toBe('')
  })

  it('opens for the param and spends it', async () => {
    renderAt('/?new=1')

    expect(screen.getByTestId('open')).toHaveTextContent('true')
    await waitFor(() => expect(screen.getByTestId('search').textContent).toBe(''))
    // spending the param must not collapse the panel it opened
    expect(screen.getByTestId('open')).toHaveTextContent('true')
  })

  it('reopens when a navigation re-carries the param', async () => {
    renderAt('/')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'recarry' }))

    expect(screen.getByTestId('open')).toHaveTextContent('true')
    await waitFor(() => expect(screen.getByTestId('search').textContent).toBe(''))

    // the param is spent, the toggle owns the state again
    await user.click(screen.getByRole('button', { name: 'toggle' }))
    expect(screen.getByTestId('open')).toHaveTextContent('false')
  })
})
