import { render } from '@testing-library/react'
import type { RenderOptions } from '@testing-library/react'
import type { ReactElement, ReactNode } from 'react'
import { vi } from 'vitest'

import { ToastProvider } from '../ui/toastContext'
import type { ToastFn } from '../ui/useToasts'

// renderWithToasts mounts `ui` under a ToastProvider whose push is a spy, so
// components that report through useToastFn can assert on the calls. Pass
// `pushToast` to assert on a caller-provided stack instead.
export function renderWithToasts(
  ui: ReactElement,
  opts?: { pushToast?: ToastFn } & Omit<RenderOptions, 'wrapper'>,
): ReturnType<typeof render> & {
  pushToast: ToastFn
  rerender: (ui: ReactElement) => void
} {
  const pushToast = opts?.pushToast ?? (vi.fn() as unknown as ToastFn)
  const wrap = (el: ReactElement): ReactElement => (
    <ToastProvider push={pushToast}>{el as ReactNode}</ToastProvider>
  )
  const view = render(wrap(ui), opts)
  return {
    ...view,
    pushToast,
    // rerender keeps the wrapper, a host remount under the same stack
    rerender: ((el: ReactElement) => view.rerender(wrap(el))) as typeof view.rerender,
  }
}
