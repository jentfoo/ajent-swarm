import { useState } from 'react'

// useDraftReset re-runs `reset` once per new draft identity: a shell stays
// mounted while sessions swap beneath it, so the fields it holds must follow
// the draft riding in. The first draft already riding the mount prefills too,
// and a closing draft (null) fires once more, so a shell can clear what the
// last one left; callers branch on null.
export function useDraftReset<T>(draft: T, reset: () => void): void {
  // seen starts null so a first draft already riding the mount resets too
  const [seen, setSeen] = useState<T | null>(null)
  if (draft !== seen) {
    setSeen(draft)
    reset()
  }
}
