import { FindBar } from './FindBar'
import type { TranscriptFind } from './useTranscriptFind'

// FindSurface is the transcript's find chrome: the closed-state Find button
// and the open-state FindBar, the pair both reading surfaces render. `find`
// is the shared hook's controller.
export function FindSurface({ find }: { find: TranscriptFind }) {
  if (find.query === null) {
    return (
      <button
        type="button"
        className="find-open"
        onClick={() => find.setQuery('')}
        aria-label="Find in transcript"
        title="Search committed history"
      >
        Find
      </button>
    )
  }
  return (
    <FindBar
      query={find.query}
      count={find.matches.length}
      active={find.activeIdx}
      activeMatch={find.activeIdx >= 0 ? find.matches[find.activeIdx] : null}
      onQuery={find.setQuery}
      onStep={find.step}
      onClose={find.close}
    />
  )
}
