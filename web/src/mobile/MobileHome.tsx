import { useCallback, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'

import type { SavedSession } from '../api/types'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { useLaunchFacts, type LaunchFacts } from '../hooks/useLaunchFacts'
import { useLaunchForm } from '../hooks/useLaunchForm'
import type { LaunchTarget } from '../hooks/useLaunchForm'
import { useNewSessionShortcut } from '../hooks/useNewSessionShortcut'
import { blockedResumeReason, useResume } from '../hooks/useResume'
import { useAuth } from '../providers/auth'
import { useSwarm } from '../providers/swarm'
import { NewerFormatBadge } from '../session/NewerFormatBadge'
import { displayName, tildePath } from '../session/names'
import { relativeTime } from '../session/rewind'
import { ListFilter } from '../ui/ListFilter'
import { inGroup } from '../ui/groups'
import type { GroupFilter } from '../ui/groups'
import { matchesQuery, normalizeQuery } from '../ui/textMatch'
import { ModelSelect, WorkspaceSelect } from '../ui/LaunchFormFields'
import { GroupFilterBar } from '../workspace/GroupFilterBar'
import { SwitcherRows } from './SwitcherRows'
import { switcherRoute, type SwitcherRow } from './switcher'
import { usePullToRefresh } from './usePullToRefresh'
import { useSwitcherRows } from './useSwitcherRows'

// the launcher caps its saved rows; the target field narrows past the cap
const maxSavedRows = 10

// MobileHome is the launcher and switcher: the new-session launcher on top,
// then the grouped live session rows (section headings included), then links
// for jobs and settings. Depth of controls trades for reachability here.
export default function MobileHome() {
  const navigate = useNavigate()
  useDocumentTitle('Sessions')
  const facts = useLaunchFacts()
  const rows = useSwitcherRows(facts.saved)
  const { refreshSessions, refreshAttention } = useSwarm()

  // pull-to-refresh re-reads both listings plus the attention digest in
  // parallel, each keeps its own error story, so a refusal only means stale
  // rows until the next poll. The status rides .pull-refresh out of flow:
  // inserting it mid-gesture must never displace the content beneath.
  const { refreshSaved } = facts
  const refreshAll = useCallback(async () => {
    await Promise.all([refreshSessions(), refreshSaved(), refreshAttention()])
  }, [refreshSessions, refreshSaved, refreshAttention])
  const surfaceRef = useRef<HTMLDivElement>(null)
  const refreshing = usePullToRefresh(surfaceRef, refreshAll)

  const open = useCallback((row: SwitcherRow) => navigate(switcherRoute(row)), [navigate])

  // the text filter narrows the rows in place, the count rides the shared box
  const [filter, setFilter] = useState('')
  const query = normalizeQuery(filter)
  // the group strip's filter is view state, never persisted; a filter whose
  // last row left reads as no filter, the focused rail's rule
  const [groupFilter, setGroupFilter] = useState<GroupFilter | null>(null)
  const alive = useMemo(() => rows.filter((r) => r.section !== 'ended'), [rows])
  const active =
    groupFilter !== null && alive.some((r) => inGroup(r, groupFilter)) ? groupFilter : null
  const scopedRows = active === null ? rows : rows.filter((r) => inGroup(r, active))
  const visible = scopedRows.filter((row) =>
    matchesQuery(query, row.label, row.sessionId, row.model, row.workspace, row.groupName),
  )

  return (
    <div className="mobile-home" ref={surfaceRef}>
      <NewSessionSection facts={facts} />

      <section aria-label="Live sessions">
        {rows.length > 0 && (
          <div className="list-filter-row">
            <ListFilter
              label="Filter sessions"
              value={filter}
              onChange={setFilter}
              resultCount={`${visible.length} of ${rows.length} sessions`}
            />
          </div>
        )}
        <GroupFilterBar rows={alive} filter={active} onChange={setGroupFilter} />
        {rows.length > 0 && visible.length === 0 ? (
          <p className="muted">
            No sessions match “{filter.trim()}”.{' '}
            <button type="button" onClick={() => setFilter('')}>
              Clear filters
            </button>
          </p>
        ) : (
          <SwitcherRows rows={visible} onOpen={open} />
        )}
      </section>

      <nav className="mobile-links" aria-label="More">
        <Link to="/jobs" data-testid="link-jobs">
          Jobs
          <span className="muted">scheduled runs and history</span>
        </Link>
        <Link to="/m/settings" data-testid="link-settings">
          Settings
          <span className="muted">theme and global settings</span>
        </Link>
      </nav>

      {refreshing && (
        <p className="pull-refresh muted" role="status">
          <span className="pull-refresh-spin" aria-hidden />
          Refreshing…
        </p>
      )}
    </div>
  )
}

// NewSessionSection keeps the launcher collapsed until asked, so the launch
// button stays one tap without its form pushing the session list down.
function NewSessionSection({ facts }: { facts: LaunchFacts }) {
  const navigate = useNavigate()
  const [open, setOpen] = useNewSessionShortcut()
  const { refreshSessions } = useSwarm()

  return (
    <section aria-label="New session">
      <h2>
        New session{' '}
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? 'Hide' : 'Launch…'}
        </button>
      </h2>
      {open && (
        <LaunchForm
          facts={facts}
          onLaunched={async (id) => {
            await refreshSessions()
            navigate(`/s/${encodeURIComponent(id)}`)
          }}
        />
      )}
    </section>
  )
}

// LaunchForm shares the desktop launch panel's form body through
// useLaunchForm: workspace suggestions drawn from every seen session
// most-recent-first with a custom free-text reveal, model choices grouped per
// provider through the shared options body, and saved-session rows for resume
// showing title or path, recency and message count. Like the desktop panel,
// an optional target picks the launch: empty starts new, a saved-session id
// resumes it, anything else is a create-or-resume session name.
function LaunchForm({
  facts,
  onLaunched,
}: {
  facts: LaunchFacts
  onLaunched: (sessionId: string) => void | Promise<void>
}) {
  const { home } = useAuth()
  const { saved, models, workspaceOptions } = facts
  // the most recent known workspace seeds the form once options exist
  const form = useLaunchForm(workspaceOptions)

  // a newer-format recording names its refusal and stands the launch down
  const [target, setTarget] = useState('')
  const trimmed = target.trim()
  const savedHit = trimmed === '' ? undefined : saved.find((row) => row.id === trimmed)
  const refusal = savedHit === undefined ? '' : blockedResumeReason(savedHit)
  const launchTarget = (): LaunchTarget => {
    if (trimmed === '') return { mode: 'new' }
    if (savedHit !== undefined) return { mode: 'resume', target: savedHit.target }
    return { mode: 'session', target: trimmed }
  }

  const launchNew = async () => {
    if (refusal !== '') return
    const res = await form.launch(launchTarget())
    if (res !== null) await onLaunched(res.sessionId)
  }

  // the empty-target slice caps the list, the target field narrows past it
  const savedQuery = normalizeQuery(trimmed)
  const shownSaved =
    savedQuery === ''
      ? saved.slice(0, maxSavedRows)
      : saved.filter((row) => matchesQuery(savedQuery, row.id, row.target, row.name, row.workspace))

  return (
    <div className="card launch-form">
      <WorkspaceSelect
        form={form}
        workspaceOptions={workspaceOptions}
        home={home}
        customPathTestId="custom-workspace"
      />
      <label>
        Session id or name (optional)
        <input
          placeholder="empty starts a new session"
          value={target}
          onChange={(ev) => setTarget(ev.target.value)}
        />
      </label>
      <ModelSelect form={form} models={models} />
      {refusal !== '' ? (
        <p className="error-text" role="alert">
          {refusal}
        </p>
      ) : (
        form.error && <p className="error-text">{form.error}</p>
      )}
      <button
        className="primary"
        type="button"
        disabled={form.busy || form.workspace.trim() === '' || refusal !== ''}
        onClick={() => void launchNew()}
        data-testid="launch-new"
      >
        {form.busy ? 'Launching…' : 'Launch'}
      </button>

      <SavedResume
        home={home}
        saved={shownSaved}
        total={saved.length}
        capped={savedQuery === '' && saved.length > maxSavedRows}
        onResumed={onLaunched}
      />
    </div>
  )
}

// SavedResume lists recorded sessions for resume, riding the shared resume
// path. Rows show title or tilde path, recency and message count, newer-format
// recordings are marked blocked and refuse instead of launching into a
// guaranteed failure. The launcher passes its capped slice, so the count line
// names what an empty target hid.
function SavedResume({
  home,
  saved,
  total,
  capped,
  onResumed,
}: {
  home?: string
  saved: SavedSession[] // the rows this list renders, maybe a capped slice
  total: number // every recorded session, the empty and cap lines read it
  capped: boolean // the empty-target slice hid rows past the cap
  onResumed: (sessionId: string) => void | Promise<void>
}) {
  const [missing, setMissing] = useState('')
  const { resume, resumingId, error } = useResume(onResumed)

  const start = (row: SavedSession) => {
    if (!row.workspace) {
      setMissing('No recorded workspace for this session; launch manually.')
      return
    }
    void resume(row.workspace, row.target, {
      model: row.model,
      commandPrefix: row.commandPrefix,
      blocked: row.blocked,
    })
  }

  return (
    <div className="saved-resume" aria-label="Saved sessions">
      <h3>Resume a saved session</h3>
      {(missing || error) && <p className="error-text">{missing || error}</p>}
      {total === 0 && <p className="muted">Nothing recorded yet.</p>}
      {capped && (
        <p className="muted">
          Showing the {maxSavedRows} most recent of {total} recorded sessions; type an id or name
          above to narrow.
        </p>
      )}
      {saved.map((row) => {
        const label = displayName(
          { sessionId: row.id, name: row.name, workspace: row.workspace },
          home,
        )
        return (
          <div key={row.id} className="saved-row card" data-testid={`saved-${row.id}`}>
            <span className="switch-top">
              <span className="switch-name">{label}</span>
              {row.blocked && <NewerFormatBadge />}
              {row.live && <span className="badge accent">live</span>}
            </span>
            <span className="muted saved-meta">
              {tildePath(row.workspace ?? '', home) || row.target} · {relativeTime(row.updatedMs)} ·{' '}
              {row.messages} message{row.messages === 1 ? '' : 's'}
            </span>
            <button
              type="button"
              disabled={row.blocked || !row.workspace || resumingId !== null}
              onClick={() => start(row)}
            >
              {resumingId === row.target ? 'Resuming…' : 'Resume'}
            </button>
          </div>
        )
      })}
    </div>
  )
}
