export type Theme = 'dark' | 'light'

// Browser chrome color per theme, applied to the meta theme-color by
// index.html's pre-paint bootstrap and reapplied by SwarmProvider on runtime
// changes. The inline bootstrap cannot import, it carries its own copy of
// these values and themeBootstrap.test.ts pins the two together.
export const chromeColors: Record<Theme, string> = {
  dark: '#101216',
  light: '#f6f7f9',
}
