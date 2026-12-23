import { useEffect, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { useSearchParams } from 'react-router'

// useNewSessionShortcut backs a launch surface's open state for the manifest's
// "New session" shortcut: it opens for ?new=1, spends the param with a replace
// once consumed so a refresh never reopens, and toggles like useState after.
export function useNewSessionShortcut(): [boolean, Dispatch<SetStateAction<boolean>>] {
  const [searchParams, setSearchParams] = useSearchParams()
  const wantsNew = searchParams.get('new') === '1'
  const [open, setOpen] = useState(wantsNew)
  if (wantsNew && !open) {
    setOpen(true) // adjusting during render, React's documented reset pattern
  }

  useEffect(() => {
    if (!wantsNew) return
    const next = new URLSearchParams(searchParams)
    next.delete('new')
    setSearchParams(next, { replace: true })
  }, [wantsNew, searchParams, setSearchParams])

  return [open, setOpen]
}
