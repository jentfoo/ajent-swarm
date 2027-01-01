// splitRows breaks text into display rows, a trailing newline ends the final
// row rather than opening a new empty one
export function splitRows(value: string): string[] {
  const rows = value.split('\n')
  if (rows.length > 1 && rows[rows.length - 1] === '') rows.pop()
  return rows
}

// trimZero drops a trailing ".0" so 200_000 reads 200k, not 200.0k.
export function trimZero(s: string): string {
  return s.endsWith('.0') ? s.slice(0, -2) : s
}

// oneLine keeps a value's first line, capped for one-row headers.
export function oneLine(text: string): string {
  const first = text.trimStart().split('\n')[0]
  return first.length > 80 ? first.slice(0, 79) + '…' : first
}
