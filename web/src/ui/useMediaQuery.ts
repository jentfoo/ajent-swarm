import { useCallback, useSyncExternalStore } from 'react'

// mobileLayout is where the phone-first chrome takes over. the section files
// repeat this breakpoint in their @media rules, change both together, since
// CSS cannot read a TS constant.
export const mobileLayout = '(max-width: 48rem)'

// useMediaQuery mirrors a CSS media query into React, driving the chrome
// switch between desktop and mobile variants of the same route tree. The
// snapshot reads the live match each render, so a swapped query reports its
// own state instead of holding the previous query's value.
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    useCallback(
      (onChange: () => void) => {
        const mql = window.matchMedia(query)
        mql.addEventListener('change', onChange)
        return () => mql.removeEventListener('change', onChange)
      },
      [query],
    ),
    () => window.matchMedia(query).matches,
  )
}
