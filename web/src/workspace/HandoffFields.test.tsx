import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { HandoffFields } from './HandoffFields'

describe('HandoffFields', () => {
  it('notes what the command leads once typed', async () => {
    const setCommand = vi.fn()
    const { rerender } = render(
      <HandoffFields
        command=""
        setCommand={setCommand}
        stopParent={false}
        setStopParent={() => {}}
        outputLeadsLabel="the child prompt"
        idPrefix="chain"
      />,
    )
    const user = userEvent.setup()
    await user.type(screen.getByPlaceholderText('e.g. git status --short'), 'git s')
    expect(setCommand).toHaveBeenCalled()
    expect(screen.queryByText(/Runs via sh -c/)).not.toBeInTheDocument()
    rerender(
      <HandoffFields
        command="git status"
        setCommand={() => {}}
        stopParent={false}
        setStopParent={() => {}}
        outputLeadsLabel="the child prompt"
        idPrefix="chain"
      />,
    )
    expect(screen.getByText(/output leading the child prompt/)).toBeInTheDocument()
  })

  it('names the stop-parent note and keeps ids per form', async () => {
    const setStopParent = vi.fn()
    const { rerender } = render(
      <HandoffFields
        command=""
        setCommand={() => {}}
        stopParent={false}
        setStopParent={setStopParent}
        outputLeadsLabel="the start prompt"
        idPrefix="queue"
      />,
    )
    const user = userEvent.setup()
    await user.click(screen.getByLabelText('Stop the parent session once the child starts'))
    expect(setStopParent).toHaveBeenCalledWith(true)

    rerender(
      <HandoffFields
        command=""
        setCommand={() => {}}
        stopParent
        setStopParent={setStopParent}
        outputLeadsLabel="the start prompt"
        idPrefix="queue"
      />,
    )
    expect(screen.getByText(/A held seat keeps it running/)).toBeInTheDocument()
    expect(screen.getByLabelText('Stop the parent session once the child starts')).toHaveAttribute(
      'id',
      'queue-stop-parent',
    )
  })
})
