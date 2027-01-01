import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'

// useLatest mirrors `value` into a ref after every commit, the React-documented
// pattern for reading the freshest props from a stable listener. Refs must not
// be written during render, so the assignment rides an effect.
export function useLatest<T>(value: T): RefObject<T> {
  const ref = useRef(value)
  useEffect(() => {
    ref.current = value
  })
  return ref
}
