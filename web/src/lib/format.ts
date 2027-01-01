// Human display names for sessions: the stored swarm title when one exists,
// else the agent's own name, else its workspace directory with $HOME folded to
// ~, else a short id. Every surface that lists sessions renders through here
// so mobile switcher rows and desktop rail rows agree on one label.
interface NamedSession {
  sessionId: string
  title?: string
  name?: string
  workspace?: string
}

// displayName picks the most readable label available for a session row.
export function displayName(
  s: Pick<NamedSession, 'sessionId' | 'title' | 'name' | 'workspace'>,
  home: string | undefined,
): string {
  if (s.title) return s.title
  if (s.name) return s.name
  if (s.workspace) return tildePath(s.workspace, home)
  return shortID(s.sessionId)
}

// tildePath renders an absolute path relative to the service's home directory.
// A path outside it stays absolute.
export function tildePath(p: string, home: string | undefined): string {
  if (!home || !p.startsWith(home + '/')) return p
  return '~' + p.slice(home.length)
}

// shortID trims a session id for display beside its title.
export function shortID(id: string): string {
  return id.length <= 12 ? id : id.slice(0, 8) + '…'
}

// relativeTime renders one age for every surface showing a timestamp's
// distance from now (rewind picker, run history, focus rail), e.g. "96m ago":
// minute precision holds two hours, past a week a short date, unreadable
// stamps stay empty. `bare` drops the trailing "ago".
export function relativeTime(
  ts: number,
  now: number = Date.now(),
  opts?: { bare?: boolean },
): string {
  if (!Number.isFinite(ts)) return ''
  const s = Math.max(0, Math.floor((now - ts) / 1000))
  const suffix = opts?.bare ? '' : ' ago'
  if (s < 60) return `${s}s${suffix}`
  const m = Math.floor(s / 60)
  if (m < 120) return `${m}m${suffix}`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h${suffix}`
  const d = Math.floor(h / 24)
  if (d < 7) return `${d}d${suffix}`
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

// absoluteTime renders a candidate's full local stamp for row tooltips.
export function absoluteTime(ts: number): string {
  if (!Number.isFinite(ts)) return ''
  return new Date(ts).toLocaleString()
}
