// LaunchToastResult is what one action reports back: whether the listings
// need a refresh once it lands.
interface LaunchToastResult {
  refresh?: boolean
}

interface LaunchToastAction {
  label: string
  run: () => Promise<LaunchToastResult | void> | void
}

export interface LaunchToastRequest {
  text: string
  action?: LaunchToastAction
}

// Launch grouping announces from the launch path, which may navigate away
// before the toast can mount. A module queue hands the request to the one
// provider above the routes, so the toast survives the screen swap.
let pending: LaunchToastRequest[] = []
let drain: ((req: LaunchToastRequest) => void) | null = null

// notifyLaunchToast queues one launch announcement for the provider.
export function notifyLaunchToast(req: LaunchToastRequest): void {
  if (drain !== null) drain(req)
  else pending.push(req)
}

// installLaunchToastDrain takes over the queue: requests raised before the
// provider mounted flush into it immediately, and the returned uninstall
// detaches it again.
export function installLaunchToastDrain(fn: (req: LaunchToastRequest) => void): () => void {
  drain = fn
  const queued = pending
  pending = []
  for (const req of queued) drain(req)
  return () => {
    drain = null
  }
}
