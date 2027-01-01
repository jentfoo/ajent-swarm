import type { ReactElement } from 'react'

// FilterEmptyState is the no-match line the list screens share: the query's
// miss names itself, an empty roster slice names its filter's copy, and the
// clear button hands the row back. Screens whose clear clears conditionally
// keep their own line.
export function FilterEmptyState({
  noun,
  emptyCopy,
  query,
  onClear,
}: {
  noun: string
  // the state filter's own no-match copy, absent when only the query empties
  // the view
  emptyCopy?: string
  query: string
  onClear: () => void
}): ReactElement {
  return (
    <p className="muted">
      {query !== '' ? `No ${noun} match “${query.trim()}”.` : emptyCopy}{' '}
      <button type="button" onClick={onClear}>
        Clear filters
      </button>
    </p>
  )
}
