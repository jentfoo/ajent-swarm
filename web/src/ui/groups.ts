import type { CSSProperties } from 'react'

// Group helpers every surface shares: the one mapping from a wire palette
// index onto the --group-color property the tint and dot rules read, so no
// surface repeats a token name, and the member counts unnamed dots report.
// Colors arrive as 1..8 (pkg/fleet's paletteSize); an out-of-range index reads
// hue 1 rather than leaving a grouped row unstyled.

const groupPaletteSize = 8

// hueOf clamps one wire index onto the palette.
function hueOf(color: number | undefined): number {
  return color !== undefined && color >= 1 && color <= groupPaletteSize ? color : 1
}

// groupColorStyle returns the style a grouped row spreads onto its element,
// empty for a row without a group.
export function groupColorStyle(
  groupId: string | undefined,
  color: number | undefined,
): CSSProperties & Record<string, string> {
  if (groupId === undefined) return {}
  return { '--group-color': `var(--group-${hueOf(color)})` }
}

// groupSwatchStyle styles one palette radio with its hue through the same
// --group-color token every grouped row spreads.
export function groupSwatchStyle(index: number): CSSProperties & Record<string, string> {
  return { '--group-color': `var(--group-${hueOf(index)})` }
}

// groupPaletteIndexes lists the wire palette indexes in order, one swatch
// radio each.
export const groupPaletteIndexes: readonly number[] = Array.from(
  { length: groupPaletteSize },
  (_, index) => index + 1,
)

// groupMemberCounts tallies one roster by group id over its rows, twins
// included, the member counts unnamed dots report.
export function groupMemberCounts<T extends { groupId?: string }>(
  rows: readonly T[],
): Map<string, number> {
  const counts = new Map<string, number>()
  for (const row of rows) {
    if (row.groupId === undefined) continue
    counts.set(row.groupId, (counts.get(row.groupId) ?? 0) + 1)
  }
  return counts
}
