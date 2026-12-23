import type { ReactElement } from 'react'

// NewerFormatBadge marks a recorded session the running ajent cannot resume:
// the transcript's format is newer than the binary reads. Every surface that
// lists recordings shares it, so the mark never drifts apart.
export function NewerFormatBadge(): ReactElement {
  return <span className="badge danger">newer format</span>
}
