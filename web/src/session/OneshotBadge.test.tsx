import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { OneshotBadge, oneshotTitle } from './OneshotBadge'

// The badge is the one one-shot marker every surface shares: a labelled chip
// where a row has room, the glyph alone where it does not, both carrying the
// same explanation.

describe('OneshotBadge', () => {
  it('labels the full chip and explains the shape on hover', () => {
    render(<OneshotBadge />)

    const badge = screen.getByText('one-shot')
    expect(badge).toHaveClass('badge', 'oneshot')
    expect(badge).toHaveAttribute('title', oneshotTitle)
    expect(badge).not.toHaveClass('compact')
  })

  it('names the glyph for assistive tech in the compact form', () => {
    render(<OneshotBadge compact />)

    const glyph = screen.getByRole('img', { name: 'one-shot' })
    expect(glyph).toHaveClass('badge', 'oneshot', 'compact')
    expect(glyph).toHaveAttribute('title', oneshotTitle)
    expect(screen.queryByText('one-shot')).not.toBeInTheDocument()
  })
})
