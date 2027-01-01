// localStorage reads and writes, best effort: corrupt storage, quota pressure
// and privacy modes degrade instead of throwing into a render or an effect.

// readStored parses one key, falling back when the entry is missing or the
// parser rejects it. `parse` owns the per-entry validation.
export function readStored<T>(key: string, parse: (raw: unknown) => T, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return fallback
    return parse(JSON.parse(raw))
  } catch {
    return fallback
  }
}

// writeStored persists one key, swallowing quota and privacy failures.
export function writeStored(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Persisting is best effort.
  }
}

// readStoredText reads one key raw: no JSON decoding, for keys shared with
// non-app readers like index.html's pre-paint script.
export function readStoredText(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

// writeStoredText persists one key raw, swallowing quota and privacy failures.
export function writeStoredText(key: string, text: string): void {
  try {
    localStorage.setItem(key, text)
  } catch {
    // Persisting is best effort.
  }
}
