import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { ToastProvider, useToastFn } from './toastContext'

describe('toastContext', () => {
  function Probe({ onRead }: { onRead: (push: ReturnType<typeof useToastFn>) => void }): null {
    onRead(useToastFn())
    return null
  }

  it('hands the provider push to readers', () => {
    const push = () => 0
    let seen: ReturnType<typeof useToastFn> | undefined
    render(
      <ToastProvider push={push}>
        <Probe onRead={(p) => (seen = p)} />
      </ToastProvider>,
    )
    expect(seen).toBe(push)
  })

  it('throws outside a provider', () => {
    expect(() => render(<Probe onRead={() => {}} />)).toThrow('useToastFn outside ToastProvider')
  })
})
