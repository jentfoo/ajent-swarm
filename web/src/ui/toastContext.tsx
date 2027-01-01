import { createContext, useContext } from 'react'
import type { ReactElement, ReactNode } from 'react'

import type { ToastFn } from './useToasts'

const ToastContext = createContext<ToastFn | null>(null)

// ToastProvider scopes one session's toast stack, the pushToast useSessionCompose
// owns. Every component under it reports through useToastFn instead of an
// onToast prop threaded through each layer.
export function ToastProvider({
  push,
  children,
}: {
  push: ToastFn
  children: ReactNode
}): ReactElement {
  return <ToastContext.Provider value={push}>{children}</ToastContext.Provider>
}

// useToastFn reads the scoped push. Every caller mounts under a provider in
// production; a test that forgets one fails loudly here.
export function useToastFn(): ToastFn {
  const push = useContext(ToastContext)
  if (push === null) throw new Error('useToastFn outside ToastProvider')
  return push
}
