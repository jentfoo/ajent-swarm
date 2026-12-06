import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { GroupDot } from './GroupDot'

describe('GroupDot', () => {
  it('labels itself with the group name', () => {
    render(<GroupDot name="the task" members={3} onOpen={() => {}} />)
    const dot = screen.getByRole('button')
    expect(dot).toHaveAttribute('aria-label', 'the task')
    expect(dot).toHaveAttribute('title', 'the task')
  })

  it('counts members for an unnamed group, singular included', () => {
    render(<GroupDot members={1} onOpen={() => {}} />)
    expect(screen.getByRole('button')).toHaveAttribute('aria-label', 'Group of 1 session')

    render(<GroupDot members={2} onOpen={() => {}} />)
    expect(screen.getByLabelText('Group of 2 sessions')).toBeInTheDocument()
  })

  it('opens the editor without leaking the press to its row', async () => {
    const user = userEvent.setup()
    const onOpen = vi.fn()
    const rowClick = vi.fn()
    render(
      // the host row opens on click, the way every dot-bearing surface does
      <div onClick={rowClick}>
        <GroupDot members={2} onOpen={onOpen} />
      </div>,
    )

    await user.click(screen.getByRole('button'))
    expect(onOpen).toHaveBeenCalledOnce()
    expect(rowClick).not.toHaveBeenCalled()
  })

  it('cancels its own dragstart, never lifting the host row or tab', () => {
    render(<GroupDot members={1} onOpen={() => {}} />)
    const dot = screen.getByRole('button')

    // a draggable host is the drag source of a plain child's press, so the
    // dot must be the source itself for this cancel to be the real one
    expect(dot).toHaveAttribute('draggable', 'true')
    const ev = new Event('dragstart', { bubbles: true, cancelable: true })
    dot.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
  })

  it('never arms a long-press on its host row', () => {
    const pointerDown = vi.fn()
    render(
      <div onPointerDown={pointerDown}>
        <GroupDot members={1} onOpen={() => {}} />
      </div>,
    )

    const ev = new Event('pointerdown', { bubbles: true, cancelable: true })
    screen.getByRole('button').dispatchEvent(ev)
    expect(pointerDown).not.toHaveBeenCalled()
  })
})
