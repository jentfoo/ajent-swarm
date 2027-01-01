// The switcher's pure model: launcher rows derived from the fleet listing
// plus the shared attention digest. Alive rows rank like the desktop rail and
// carry the queue they render under, with pinned sessions pulled ahead under
// their own Pinned heading in pin order whatever their live state (the same
// split the desktop focus rail renders), and a trailing Recent section of ended
// runs so a fresh exit stays one tap from resume: at least minEndedRows
// always, plus every exit inside the recent window however many ran.
//
// One pipeline serves both devices: the workspace provider ranks the digest
// (rankAttention, which anchors chained rows and clusters groups) and hands
// the flattened order in as `ranked`; the rows take their order from it.
// Callers without a ranked order derive the same pipeline themselves, so
// groupSwitcherRows never re-sorts: it only slices the sections and caps the
// ended tail.
import { childEnded, type SavedSession, type SessionStatus } from '../api/types'
import {
  anchorChained,
  attentionItemFor,
  attentionQueue,
  attentionSectionTitles,
  clusterGrouped,
  compareAttention,
  instanceKey,
  isActionable,
  sessionBadgeOf,
  splitPinned,
  type AttentionItem,
  type AttentionQueue,
  type AttentionSort,
  type SessionBadge,
} from '../state/attention'

// The ended tail keeps at least minEndedRows rows, older runs beyond that
// drop off, staying reachable through saved sessions and their transcripts.
const minEndedRows = 4

// Everything ended within this window stays listed beside the minimum. This
// mirrors pkg/fleet's listing cap, so both surfaces agree by construction.
const endedWindowMs = 2 * 60 * 60 * 1000

type SwitcherStatus = SessionBadge | 'ended'

// SwitcherSection mirrors the desktop rail's queues: pinned sessions lead
// under Pinned, states wanting a human answer render under Needs input, idle
// agents under Waiting, busy and digest-less rows under Working, and the
// exited tail last.
type SwitcherSection = AttentionQueue | 'ended' | 'pinned'

// SwitcherRow is one launcher row: the listing record it came from beside the
// derived facts the rows render. The listing carries the resume and badge
// facts (workspace, seat, group, one-shot, model), the digest the attention
// ones (status, reason, check-off, wait).
export interface SwitcherRow {
  sessionId: string
  pid?: number // instance discriminator: twin rows share a session id
  listing: SessionStatus
  label: string // rendered through the shared display-name helper upstream
  status: SwitcherStatus
  section: SwitcherSection // rail queue or pin pull-ahead, fixed at build time
  reason: string // one-line digest reason when attention knows this session
  queued: number // prompts waiting in the session's queue; badged on launcher rows
  checkOff: boolean // a row that may be acknowledged; waiting rows refuse
  since?: number // unix ms the digest's state started, the alive row's wait
  chainedOn?: string // the session this row waits behind, drives Working anchoring
  blocked?: boolean // newer-format recording, folded in from the saved listing
}

// GroupedSwitcherRows is one rendered queue: its id keys and styles the
// block, the title heads it, and the rows keep their incoming order.
interface GroupedSwitcherRows {
  section: SwitcherSection
  title: string
  rows: SwitcherRow[]
}

const sectionOrder: readonly SwitcherSection[] = ['pinned', 'needs', 'waiting', 'working', 'ended']

// buildSwitcherRows folds the listing and attention items into launcher rows.
// Attention is optional: a missing digest merely drops badges and reasons
// until its next poll. A `ranked` order (the provider's rankAttention,
// flattened) decides the alive rows' order when given; without one the same
// pipeline runs here over the shared compare.
export function buildSwitcherRows(
  sessions: readonly SessionStatus[],
  labelFor: (s: SessionStatus) => string,
  items?: readonly AttentionItem[],
  pinnedSessionIds?: readonly string[],
  ranked?: readonly AttentionItem[],
): SwitcherRow[] {
  const digestItems = items ?? []
  const digestFor = (s: SessionStatus): AttentionItem | undefined =>
    attentionItemFor(digestItems, s.sessionId, s.pid)

  const alive: AliveRow[] = []
  const exited: SwitcherRow[] = []
  for (const s of sessions) {
    if (childEnded(s.state)) {
      exited.push({
        sessionId: s.sessionId,
        pid: s.pid,
        listing: s,
        label: labelFor(s),
        status: 'ended',
        section: 'ended',
        reason: s.detail ?? '',
        queued: 0, // waiting work cannot outlive the run
        checkOff: false,
      })
      continue
    }
    const item = digestFor(s)
    const entry: AttentionSort = {
      sessionId: s.sessionId,
      kind: item?.kind,
      since: item?.since,
      queuedAt: item?.queuedAt,
      parked: item?.parked,
      parkedAt: item?.parkedAt,
      chainedOn: item?.chainedOn,
    }
    alive.push({
      ...entry,
      row: {
        sessionId: s.sessionId,
        pid: s.pid,
        listing: s,
        label: labelFor(s),
        status: sessionBadgeOf(s.running, item),
        // the row's rail queue: digest-less rows share Working, exactly as
        // attentionRank places them
        section: attentionQueue(entry),
        reason: item?.reason ?? '',
        queued: s.queued,
        checkOff: item !== undefined && isActionable(item.kind),
        chainedOn: item?.chainedOn,
        since: item?.since,
      },
    })
  }

  // Pinned alive rows leave their queue and lead in pin order, ended ones
  // stay put; the queues below keep only the unpinned rest. Twin instances
  // share a session id, so both follow it. The sort reads the digest's own
  // facts, the rows carry only what they render.
  const pins = pinnedSessionIds ?? []
  const { pinned, rest } = splitPinned(alive, pins)
  if (ranked !== undefined) {
    // the shared pipeline: rows with a digest item sit at their rail position,
    // digest-less rows follow by the shared compare
    const at = new Map(ranked.map((item, i) => [instanceKey(item.sessionId, item.pid), i] as const))
    rest.sort((a, b) => {
      const ia = at.get(instanceKey(a.sessionId, a.row.pid))
      const ib = at.get(instanceKey(b.sessionId, b.row.pid))
      if (ia !== undefined && ib !== undefined) return ia - ib
      if (ia !== undefined) return -1
      if (ib !== undefined) return 1
      return compareAttention(a, b)
    })
  } else {
    // the fallback derives the rail order itself: the shared compare, then
    // the anchor and cluster passes rankAttention runs per queue, keyed by
    // the rows' own instances so twins never collapse. The cluster keys read
    // the listing's group facts, the digest standing in while it lags.
    rest.sort(compareAttention)
    const bySection = (section: SwitcherSection) =>
      rest
        .filter((a) => a.row.section === section)
        .map((a) => ({
          ...a.row,
          groupId: a.row.listing.groupId ?? digestFor(a.row.listing)?.groupId,
        }))
    const ordered = [
      ...clusterGrouped(bySection('needs')),
      ...clusterGrouped(bySection('waiting')),
      ...clusterGrouped(anchorChained(bySection('working'))),
    ]
    exited.sort((a, b) => (b.listing.exitedAt ?? 0) - (a.listing.exitedAt ?? 0))
    return [
      ...pinned.map((a) => ({ ...a.row, section: 'pinned' as const })),
      ...ordered,
      ...capEnded(exited),
    ]
  }
  exited.sort((a, b) => (b.listing.exitedAt ?? 0) - (a.listing.exitedAt ?? 0))
  return [
    ...pinned.map((a) => ({ ...a.row, section: 'pinned' as const })),
    ...rest.map((a) => a.row),
    ...capEnded(exited),
  ]
}

// capEnded keeps the pinned minimum plus every exit inside the recent window
// rows arrive most-recent-first, so everything past the window drops as one
// tail. Rows without a timestamp rank oldest and only fill the minimum.
function capEnded(rows: readonly SwitcherRow[]): SwitcherRow[] {
  if (rows.length <= minEndedRows) return [...rows]
  const now = Date.now()
  let kept = minEndedRows
  while (
    kept < rows.length &&
    rows[kept].listing.exitedAt !== undefined &&
    now - rows[kept].listing.exitedAt! <= endedWindowMs
  ) {
    kept++
  }
  return rows.slice(0, kept)
}

// markBlockedRecordings folds the saved listing's blocked fact into the rows,
// matched by recording id, the session id both listings key on. Only true is
// ever set: the listing has no blocked fact to clear one with.
export function markBlockedRecordings(
  rows: readonly SwitcherRow[],
  saved: readonly SavedSession[],
): SwitcherRow[] {
  const blocked = new Set(saved.filter((r) => r.blocked).map((r) => r.id))
  return rows.map((r) => (blocked.has(r.sessionId) ? { ...r, blocked: true } : r))
}

// switcherRoute picks the mobile route for one switcher row: ended sessions
// read their transcript read-only, alive ones join the live session view.
// Every mobile surface that opens a switcher row navigates through this, so
// the two routes can never drift apart.
export function switcherRoute(row: SwitcherRow): string {
  return row.status === 'ended'
    ? readRoute(row.sessionId)
    : `/s/${encodeURIComponent(row.sessionId)}`
}

// groupSwitcherRows slices rows into rail-ordered queues for rendering without
// re-sorting: buildSwitcherRows already ran the shared pipeline, so sections
// keep their incoming order and only the ended tail is capped here (the render
// path enforces the window even when a producer skips it). Empty queues drop
// out.
export function groupSwitcherRows(rows: readonly SwitcherRow[]): GroupedSwitcherRows[] {
  return sectionOrder.flatMap((section): GroupedSwitcherRows[] => {
    const matched = rows.filter((r) => r.section === section)
    const ordered = section === 'ended' ? capEnded(matched) : matched
    if (ordered.length === 0) return []
    // only the ended tail is switcher-specific, alive headings read the
    // shared queue titles plus Pinned so the launcher cannot drift from the
    // desktop rail
    const title =
      section === 'ended'
        ? 'Recent'
        : section === 'pinned'
          ? 'Pinned'
          : attentionSectionTitles[section]
    return [{ section, title, rows: ordered }]
  })
}

// AliveRow pairs a row with the sort facts the shared attention order reads:
// rows without a digest carry only their session id, so they rank with
// working yet stay name-stable.
interface AliveRow extends AttentionSort {
  row: SwitcherRow
}

// settingsRoute is the phone's global settings screen, one constant so the
// route table and every link stay in step.
export const settingsRoute = '/m/settings'

// readRoute names one ended session's transcript route, readRoutePrefix is
// the check MobileShell's sessions-or-chrome test starts with.
export const readRoutePrefix = '/m/read'

export function readRoute(sessionId: string): string {
  return `${readRoutePrefix}/${encodeURIComponent(sessionId)}`
}
