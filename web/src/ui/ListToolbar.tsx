import type { ReactElement, ReactNode } from 'react'

import { ListFilter } from './ListFilter'

interface StateFilterOption {
  value: string
  label: string
}

// ListToolbar is the list screens' one filter row: the shared filter box with
// its hotkey and result count, plus the optional state select. Screens whose
// selects carry labels or extra filters keep their own row.
export function ListToolbar({
  label,
  value,
  onChange,
  resultCount,
  state,
  children,
}: {
  label: string
  value: string
  onChange: (query: string) => void
  resultCount?: string
  state?: {
    value: string
    onChange: (value: string) => void
    options: readonly StateFilterOption[]
  }
  children?: ReactNode
}): ReactElement {
  return (
    <div className="list-filter-row">
      <ListFilter
        label={label}
        value={value}
        onChange={onChange}
        hotkey
        resultCount={resultCount}
      />
      {state !== undefined && (
        <select
          value={state.value}
          aria-label="Filter by state"
          onChange={(ev) => state.onChange(ev.target.value)}
        >
          {state.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
      {children}
    </div>
  )
}
