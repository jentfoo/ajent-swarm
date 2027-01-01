import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { AttachmentChips } from './AttachmentChips'
import type { UploadItem } from './useAttachments'

function chip(overrides: Partial<UploadItem>): UploadItem {
  return { id: 'u1', name: 'notes.md', status: 'pending', ...overrides }
}

describe('AttachmentChips', () => {
  it('names each chip state for sighted readers', () => {
    render(
      <AttachmentChips
        uploads={[
          chip({ id: 'a', name: 'queued.md', status: 'pending' }),
          chip({ id: 'b', name: 'flying.png', status: 'uploading' }),
          chip({ id: 'c', name: 'landed.png', status: 'done', reference: '@/store/x' }),
          chip({ id: 'd', name: 'dead.png', status: 'failed' }),
        ]}
        onRemove={() => {}}
      />,
    )
    expect(screen.getByText('Queued')).toBeInTheDocument()
    expect(screen.getByText('Uploading')).toBeInTheDocument()
    expect(screen.getByText('Attached')).toBeInTheDocument()
    expect(screen.getByText('Failed')).toBeInTheDocument()
  })

  it('removes only a queued chip', async () => {
    const onRemove = vi.fn()
    render(
      <AttachmentChips
        uploads={[chip({ id: 'u1', name: 'queued.md', status: 'pending' })]}
        onRemove={onRemove}
      />,
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Remove queued.md' }))
    expect(onRemove).toHaveBeenCalledWith('u1')
  })
})
