import { ChildState } from '../api/types'
import type { SessionStatus } from '../api/types'
import type { SwitcherRow } from '../mobile/switcher'

export interface SwitcherRowOverrides extends Partial<Omit<SwitcherRow, 'listing'>> {
  // the listing record's own overrides, the facts a case reads
  listing?: Partial<SessionStatus>
}

// switcherRow builds one launcher row for tests: a default online listing
// under the given overrides, so fixtures name only what a case reads.
export function switcherRow(overrides: SwitcherRowOverrides = {}): SwitcherRow {
  const { listing, ...rest } = overrides
  const base: SessionStatus = {
    sessionId: '01A',
    state: ChildState.Online,
    seatHeld: false,
    seatOurs: false,
    running: false,
    idle: true,
    queued: 0,
    openInteractions: 0,
    // external keeps the swarm badge off, fixtures opt into it
    spawnedBy: 'external',
    ...listing,
  }
  return {
    sessionId: base.sessionId,
    pid: base.pid,
    listing: base,
    label: 'project',
    status: 'idle',
    section: 'working',
    reason: '',
    queued: 0,
    checkOff: false,
    ...rest,
  }
}
