import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'

import { describeError } from '../api/errors'
import { jobsApi, runsApi, tools as toolsApi } from '../api/endpoints'
import type { Job, Run, ToolState } from '../api/types'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { useLaunchFacts } from '../hooks/useLaunchFacts'
import { usePoll } from '../hooks/usePoll'
import { mobileLayout, useMediaQuery } from '../hooks/useMediaQuery'
import { useAuth } from '../providers/auth'
import { tildePath } from '../session/names'
import { JobEditor } from '../jobs/JobEditor'
import { QueueComposer } from '../jobs/QueueComposer'
import { draftFromJob, duplicateDraft, toPayload } from '../jobs/jobDraft'
import type { JobDraft } from '../jobs/jobDraft'
import { JobTabs } from '../jobs/JobTabs'
import { formatSlot, runStatusClass, scheduleSummary, sortJobsForDisplay } from '../jobs/schedule'
import { ListFilter } from '../ui/ListFilter'
import { matchesQuery, normalizeQuery } from '../ui/textMatch'

const pollJobsMs = 10_000
// A page deep enough that every job's latest run is on it for most installs.
const lastRunPage = 200
// Auxiliary failure copy: the history read failing never blanks the loaded
// job list, the Last run column falls back to its dash instead.
const lastRunsWarning = 'Run history unavailable, last-run facts may be stale.'

// The compact state choice beside the text search: every row, or one enablement.
type JobStateFilter = 'all' | 'enabled' | 'disabled'

// jobsTitle names the tab title for the editor route's state: the list, its
// fixed siblings, or the edited job once its row is loaded.
function jobsTitle(editingId: string | number | undefined, editing: Job | undefined): string {
  if (editingId === 'new') return 'New job'
  if (editingId === 'queue') return 'Queue a prompt'
  if (typeof editingId !== 'number' || Number.isNaN(editingId)) return 'Scheduled jobs'
  return editing !== undefined ? `Edit job ${editing.name}` : `Job #${editingId}`
}

// JobsHome lists scheduled jobs over /api/jobs: plain-language schedules,
// next fire times, an optimistic enabled toggle and manual fires, with the
// Last run facts linking into the job-filtered run history. Each row's
// display data derives once and renders twice: the desktop table above the
// shared 48rem breakpoint (hooks/useMediaQuery.mobileLayout), stacked cards
// below it. The editor rides the same route tree (/jobs/new, /jobs/:id) as a
// modal on desktop and a full-screen form under the mobile breakpoint.
export default function JobsHome() {
  const { jobId } = useParams()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const mobile = useMediaQuery(mobileLayout)
  const { home } = useAuth()

  const [jobs, setJobs] = useState<Job[] | null>(null)
  const [lastRuns, setLastRuns] = useState<Map<number, Run>>(new Map())
  const [error, setError] = useState('')
  // the newest load's auxiliary failure, cleared by its first success
  const [lastRunsNotice, setLastRunsNotice] = useState('')
  const [notice, setNotice] = useState('')
  // local view state: the list narrows, toggles and editor lookups read the
  // full stored order below
  const [filter, setFilter] = useState('')
  const [stateFilter, setStateFilter] = useState<JobStateFilter>('all')

  // Toggles in flight hold their rows out of poll results, so a poll that read
  // pre-toggle state cannot flip the checkbox back mid-request. Counted per
  // row, since a second click may overlap the first.
  const pendingToggles = useRef(new Map<number, number>())
  // Manual fires in flight, per row: a pending id disables its Run now
  // button so one click cannot start two runs.
  const [firingIds, setFiringIds] = useState<Set<number>>(new Set())
  // Monotonic load token, so only the newest load's response applies.
  const loadToken = useRef(0)

  // Editing state derives from the route: /jobs/new, /jobs/queue or /jobs/<id>.
  // The fixed routes ride the :jobId param the same way 'new' always has, so
  // both AuthGate trees serve them without extra registrations.
  const editingId =
    jobId === undefined || jobId === 'new' || jobId === 'queue' ? jobId : Number(jobId)
  const editing =
    typeof editingId === 'number' && !Number.isNaN(editingId)
      ? jobs?.find((j) => j.id === editingId)
      : undefined

  useDocumentTitle(jobsTitle(editingId, editing))

  // A duplicate link (/jobs/new?from=<id>) seeds the create form from a loaded
  // row: the editor fixes its draft at mount, so seeding waits for the jobs
  // load. A stale id opens plain.
  const wantsSeed = editingId === 'new' && searchParams.get('from') !== null
  const seed = useMemo(() => {
    if (!wantsSeed || jobs === null) return undefined
    const from = Number(searchParams.get('from'))
    const source = Number.isInteger(from) ? jobs.find((j) => j.id === from) : undefined
    return source === undefined ? undefined : duplicateDraft(source)
  }, [wantsSeed, searchParams, jobs])

  // The editor fixes its draft at mount, so its key covers every draft source:
  // the edited job id, or the duplicate seed's from param. A direct route swap
  // (/jobs/5 -> /jobs/7, or one seed for another) then remounts the form with
  // the new target's values instead of saving one row onto another. Normal
  // in-app navigation closes through /jobs, which unmounts.
  const editorKey = editingId === 'new' ? `new?from=${searchParams.get('from') ?? ''}` : editingId

  // Rows render soonest next fire first, display only: jobs keeps its stored
  // order for the toggle holds and editor lookups above.
  const sortedJobs = useMemo(() => (jobs ? sortJobsForDisplay(jobs) : []), [jobs])

  // The filter runs downstream of that sort, so a narrowed list keeps its
  // display order, and matches the full prompt, never the clipped excerpt the
  // row renders. Queued and scheduled rows share one match.
  const query = normalizeQuery(filter)
  const visibleJobs = useMemo(
    () =>
      sortedJobs.filter(
        (job) =>
          (stateFilter === 'all' || (stateFilter === 'enabled') === job.enabled) &&
          matchesQuery(query, job.name, job.workspace, job.prompt),
      ),
    [sortedJobs, query, stateFilter],
  )

  // One derivation feeds both presentations, so a phone card can never show a
  // fact the table row would have rendered differently. The breakpoint swap is
  // presentational only: state, polling and actions live in JobsHome itself.
  const rows = useMemo(
    () => visibleJobs.map((job) => ({ job, facts: jobRowFacts(job, home, lastRuns.get(job.id)) })),
    [visibleJobs, home, lastRuns],
  )

  const load = useCallback(async () => {
    const token = ++loadToken.current
    // The listings stand alone: a failed history read must not blank a loaded
    // job list, and a failed job list keeps its own alert. One shared token
    // keeps both commits monotonic under overlapping loads.
    const [jobsRes, runsRes] = await Promise.allSettled([
      jobsApi.list(),
      runsApi.list(undefined, lastRunPage),
    ])
    if (token !== loadToken.current) return // a newer load superseded this one
    if (jobsRes.status === 'fulfilled') {
      setJobs((current) => {
        const held = new Map(
          (current ?? [])
            .filter((j) => (pendingToggles.current.get(j.id) ?? 0) > 0)
            .map((j) => [j.id, j]),
        )
        if (held.size === 0) return jobsRes.value
        return jobsRes.value.map((j) => held.get(j.id) ?? j)
      })
      setError('')
    } else {
      setError(describeError(jobsRes.reason, 'Loading jobs failed.'))
    }
    // a stale lastRuns map survives a failed read: the column may read old
    // facts until the next poll, which the notice names
    if (runsRes.status === 'fulfilled') {
      setLastRuns(latestRunByJob(runsRes.value))
      setLastRunsNotice('')
    } else {
      setLastRunsNotice(lastRunsWarning)
    }
  }, [])

  // The poll's initial tick covers the mount-time load.
  usePoll(() => void load(), pollJobsMs)

  // replace keeps closed editor routes out of history: Back from the list
  // resumes where the viewer came from instead of reopening a settled form
  const closeEditor = useCallback(() => navigate('/jobs', { replace: true }), [navigate])

  const onSaved = useCallback(
    async (saved: Job | undefined) => {
      setNotice(saved !== undefined ? `Job “${saved.name}” saved.` : 'Job deleted.')
      await closeEditor()
      void load()
    },
    [closeEditor, load],
  )

  const onQueued = useCallback(
    async (job: Job) => {
      setNotice(`Queued “${job.name}”.`)
      await closeEditor()
      void load()
    },
    [closeEditor, load],
  )

  // toggle flips the row optimistically and reverts when the backend refuses,
  // then load() re-syncs with server truth (a toggle moves nextRunAt too). The
  // PUT rides the editor's payload shaping, so a recurring row never echoes its
  // stored slot: a stale echo would read as a schedule change and silently move
  // the next fire. Polls hold off until every overlapping toggle settles;
  // overlaps may end one step off for the next poll to converge.
  const toggle = async (job: Job) => {
    pendingToggles.current.set(job.id, (pendingToggles.current.get(job.id) ?? 0) + 1)
    setJobs((rows) =>
      (rows ?? []).map((j) => (j.id === job.id ? { ...j, enabled: !j.enabled } : j)),
    )
    try {
      const draft = { ...draftFromJob(job), enabled: !job.enabled }
      await jobsApi.update(job.id, toPayload(draft, job.id))
      await load()
    } catch (err) {
      setJobs((rows) =>
        (rows ?? []).map((j) => (j.id === job.id ? { ...j, enabled: job.enabled } : j)),
      )
      setError(describeError(err, 'Updating the job failed.'))
    } finally {
      const left = (pendingToggles.current.get(job.id) ?? 1) - 1
      if (left <= 0) pendingToggles.current.delete(job.id)
      else pendingToggles.current.set(job.id, left)
    }
  }

  const fire = async (job: Job) => {
    if (firingIds.has(job.id)) return
    setFiringIds((current) => new Set(current).add(job.id))
    try {
      const run = await jobsApi.fire(job.id)
      setNotice(`Run #${run.id} started.`)
      setError('')
      void load() // the fresh run row lands without waiting out the poll
    } catch (err) {
      setError(describeError(err, 'Manual fire failed.'))
    } finally {
      setFiringIds((current) => {
        const next = new Set(current)
        next.delete(job.id)
        return next
      })
    }
  }

  return (
    <div aria-label="Jobs">
      <JobTabs active="jobs" />

      <div className="session-header">
        <h1 className="page-title">Scheduled jobs</h1>
        <span className="spacer" style={{ flex: 1 }} />
        {editingId === undefined && (
          <>
            <Link to="/jobs/queue" className="btn">
              Queue
            </Link>
            <Link to="/jobs/new" className="btn primary">
              New job
            </Link>
          </>
        )}
      </div>

      {notice !== '' && (
        <p className="muted" role="status">
          {notice}
        </p>
      )}
      {error !== '' && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      {lastRunsNotice !== '' && (
        <p className="muted" role="status">
          {lastRunsNotice}
        </p>
      )}

      {jobs !== null && jobs.length > 0 && (
        <div className="list-filter-row">
          <ListFilter
            label="Filter jobs"
            value={filter}
            onChange={setFilter}
            hotkey
            resultCount={`${visibleJobs.length} of ${jobs.length} jobs`}
          />
          <select
            value={stateFilter}
            aria-label="Filter by state"
            onChange={(ev) => setStateFilter(ev.target.value as JobStateFilter)}
          >
            <option value="all">All</option>
            <option value="enabled">Enabled</option>
            <option value="disabled">Disabled</option>
          </select>
        </div>
      )}

      {jobs === null && error === '' ? (
        <p className="muted" role="status" aria-busy="true">
          Loading jobs…
        </p>
      ) : jobs !== null && jobs.length === 0 && editingId === undefined ? (
        <p className="muted">
          No scheduled jobs yet. Create one to launch ajent on a schedule, or queue a single prompt
          for the next idle moment.
        </p>
      ) : jobs !== null && jobs.length > 0 && visibleJobs.length === 0 ? (
        <p className="muted">
          {query !== ''
            ? `No jobs match “${filter.trim()}”.`
            : `No ${stateFilter === 'enabled' ? 'enabled' : 'disabled'} jobs.`}{' '}
          <button
            type="button"
            onClick={() => {
              setFilter('')
              setStateFilter('all')
            }}
          >
            Clear filters
          </button>
        </p>
      ) : jobs !== null && jobs.length > 0 ? (
        mobile ? (
          <div className="job-cards" role="list">
            {rows.map(({ job, facts }) => (
              <JobCard
                key={job.id}
                job={job}
                facts={facts}
                firing={firingIds.has(job.id)}
                onToggle={() => void toggle(job)}
                onFire={() => void fire(job)}
              />
            ))}
          </div>
        ) : (
          <table className="jobs-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Schedule</th>
                <th>Next run</th>
                <th>Last run</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map(({ job, facts }) => (
                <JobTableRow
                  key={job.id}
                  job={job}
                  facts={facts}
                  firing={firingIds.has(job.id)}
                  onToggle={() => void toggle(job)}
                  onFire={() => void fire(job)}
                />
              ))}
            </tbody>
          </table>
        )
      ) : null}

      {typeof editingId === 'number' && Number.isNaN(editingId) ? (
        <p className="error-text">That job id is not a number.</p>
      ) : typeof editingId === 'number' && jobs !== null && editing === undefined ? (
        <p className="error-text" role="alert">
          That job no longer exists.
        </p>
      ) : jobs === null && (typeof editingId === 'number' || wantsSeed) ? (
        <p className="muted" role="status" aria-busy="true">
          Loading job…
        </p>
      ) : editingId === 'queue' ? (
        <QueueWithFacts onClose={closeEditor} onQueued={onQueued} />
      ) : editingId !== undefined ? (
        <EditorWithFacts
          key={editorKey}
          job={editing}
          seed={seed}
          onClose={closeEditor}
          onSaved={onSaved}
        />
      ) : null}
    </div>
  )
}

// latestRunByJob reduces a runs page to each job's newest run for the Last
// run badge. The page can hold several runs of one job, and ids increase,
// so the highest id per job is its latest regardless of row order.
function latestRunByJob(runs: Run[]): Map<number, Run> {
  const latest = new Map<number, Run>()
  for (const r of runs) {
    if (r.jobId === undefined) continue
    const seen = latest.get(r.jobId)
    if (seen === undefined || r.id > seen.id) latest.set(r.jobId, r)
  }
  return latest
}

// useJobFacts gathers the picker facts the job forms suggest from: known
// workspaces across live and saved sessions via the shared launch-facts hook,
// model keys and tool rows from live ones.
function useJobFacts() {
  const { models, workspaceOptions } = useLaunchFacts()
  const [toolOptions, setToolOptions] = useState<ToolState[]>([])

  useEffect(() => {
    let alive = true
    toolsApi
      .options()
      .then((rows) => alive && setToolOptions(rows))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  return { models: models.map((m) => m.key), workspaceOptions, toolOptions }
}

function EditorWithFacts({
  job,
  seed,
  onClose,
  onSaved,
}: {
  job?: Job
  seed?: JobDraft
  onClose: () => void
  onSaved: (job: Job | undefined) => Promise<void>
}) {
  const facts = useJobFacts()

  // The editor suggests model keys through its free-text datalist, browsers
  // only offer plain options there, so grouping stays in the select pickers.
  return (
    <JobEditor
      job={job}
      seed={seed}
      workspaces={facts.workspaceOptions}
      models={facts.models}
      toolOptions={facts.toolOptions}
      onSaved={onSaved}
      onCancel={onClose}
    />
  )
}

function QueueWithFacts({
  onClose,
  onQueued,
}: {
  onClose: () => void
  onQueued: (job: Job) => Promise<void>
}) {
  const facts = useJobFacts()
  return (
    <QueueComposer
      workspaces={facts.workspaceOptions}
      models={facts.models}
      toolOptions={facts.toolOptions}
      onQueued={onQueued}
      onCancel={onClose}
    />
  )
}

// Excerpt pairs a row's clipped text with what the clip hides, so every
// presentation carries the same tooltip.
type Excerpt = {
  text: string
  title: string
}

// JobRowFacts is one job's display data shared by the desktop table row and
// the phone card, derived once per load so the two layouts cannot drift.
type JobRowFacts = {
  path: string
  prompt?: Excerpt
  queued: boolean
  scheduleText: string
  nextRunText: string
  lastStatus?: { label: string; className: string }
  errorExcerpt?: Excerpt
}

// jobRowFacts reduces a job and its newest run to the strings both layouts
// render: tilde workspace, prompt excerpt, cadence or queued badge, next slot
// and last outcome. A disabled or unscheduled row shows an em dash slot.
function jobRowFacts(job: Job, home: string | undefined, lastRun?: Run): JobRowFacts {
  return {
    path: tildePath(job.workspace, home),
    prompt: job.prompt ? { text: job.prompt.slice(0, 80), title: job.prompt } : undefined,
    queued: Boolean(job.queued),
    scheduleText: scheduleSummary(job),
    nextRunText: job.queued
      ? job.nextRunAt
        ? 'when idle'
        : '—'
      : job.enabled && job.nextRunAt
        ? formatSlot(job.nextRunAt, job.tz)
        : '—',
    lastStatus:
      lastRun === undefined
        ? undefined
        : { label: lastRun.status, className: runStatusClass(lastRun.status) },
    errorExcerpt: lastRun?.error ? { text: lastRun.error, title: lastRun.error } : undefined,
  }
}

type JobRowProps = {
  job: Job
  facts: JobRowFacts
  firing: boolean
  onToggle: () => void
  onFire: () => void
}

// JobExcerpt renders one clipped row line with the full text as its tooltip,
// the desktop table cell's presentation.
function JobExcerpt({ className, excerpt }: { className: string; excerpt: Excerpt }) {
  return (
    <div className={`muted small-note ${className}`} title={excerpt.title}>
      {excerpt.text}
    </div>
  )
}

// JobToggle is the optimistic enabled switch, JobsHome reverts on refusal.
function JobToggle({ job, onToggle }: { job: Job; onToggle: () => void }) {
  return (
    <label className="toggle-row">
      <input
        type="checkbox"
        checked={job.enabled}
        onChange={onToggle}
        aria-label={`${job.enabled ? 'Disable' : 'Enable'} ${job.name}`}
      />
      enabled
    </label>
  )
}

// PlayIcon is the run-now glyph, the shared stroke-icon dialect.
function PlayIcon(): ReactNode {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polygon points="6 3 20 12 6 21 6 3" />
    </svg>
  )
}

function JobTableRow({ job, facts, firing, onToggle, onFire }: JobRowProps) {
  return (
    <tr data-testid={`job-${job.id}`}>
      <td>
        <Link to={`/jobs/${job.id}`}>{job.name}</Link>
        <div className="muted small-note">{facts.path}</div>
        {facts.prompt && <JobExcerpt className="run-prompt-cell" excerpt={facts.prompt} />}
      </td>
      <td>{facts.queued ? <span className="badge accent">queued</span> : facts.scheduleText}</td>
      <td className="tnum">{facts.nextRunText}</td>
      <td>
        {facts.lastStatus === undefined ? (
          '—'
        ) : (
          <LastRunLink job={job}>
            <span className={facts.lastStatus.className}>{facts.lastStatus.label}</span>
            {facts.errorExcerpt && (
              <JobExcerpt className="run-error-excerpt" excerpt={facts.errorExcerpt} />
            )}
          </LastRunLink>
        )}
      </td>
      <td>
        <JobToggle job={job} onToggle={onToggle} />
        <div className="job-row-actions">
          <Link to={`/jobs/${job.id}`} className="btn" aria-label={`Edit ${job.name}`}>
            Edit
          </Link>
          <Link to={`/jobs/new?from=${job.id}`} className="btn" aria-label={`Copy ${job.name}`}>
            Copy
          </Link>
          <button
            type="button"
            title="Run now"
            aria-label={`Run ${job.name} now`}
            disabled={firing}
            onClick={onFire}
          >
            {firing ? 'Starting…' : <PlayIcon />}
          </button>
        </div>
      </td>
    </tr>
  )
}

// LastRunLink carries the Last run facts into the job-filtered history for
// both layouts, job-only so later history stays visible. The dash has no run
// to inspect and stays plain text.
function LastRunLink({ job, children }: { job: Job; children: ReactNode }) {
  return (
    <Link to={`/jobs/runs?job=${job.id}`} aria-label={`Run history for ${job.name}`}>
      {children}
    </Link>
  )
}

// JobCard is the phone presentation: one stacked card per job wearing the
// switcher rows' touch language (last-run status beside the label, 44px
// action floors) with labeled lines standing in for the table headers.
function JobCard({ job, facts, firing, onToggle, onFire }: JobRowProps) {
  return (
    <div className="job-card" role="listitem" data-testid={`job-${job.id}`}>
      <span className="switch-top">
        <span className="switch-name">{job.name}</span>
        {facts.lastStatus && (
          <LastRunLink job={job}>
            <span className={facts.lastStatus.className}>{facts.lastStatus.label}</span>
          </LastRunLink>
        )}
      </span>
      <div className="muted small-note">{facts.path}</div>
      {/* the card renders the full text unclipped, no tooltip to reach for */}
      {facts.prompt && <p className="run-card-text">{facts.prompt.title}</p>}
      {/* the schedule cell's badge-or-summary beside the next-run slot, with a
          label since phones have no column headers to read them from */}
      <div className="job-card-when">
        {facts.queued ? <span className="badge accent">queued</span> : facts.scheduleText}
        <span className="muted">Next run: {facts.nextRunText}</span>
      </div>
      {facts.errorExcerpt && (
        <p className="muted small-note run-card-text">{facts.errorExcerpt.title}</p>
      )}
      {/* switch-actions carries the 44px floors and wrap; the toggle joins it
          so every card control sits in one touch-sized action row */}
      <div className="switch-actions">
        <JobToggle job={job} onToggle={onToggle} />
        <Link to={`/jobs/new?from=${job.id}`} className="btn" aria-label={`Copy ${job.name}`}>
          Copy
        </Link>
        <button
          type="button"
          title="Run now"
          aria-label={`Run ${job.name} now`}
          disabled={firing}
          onClick={onFire}
        >
          {firing ? 'Starting…' : <PlayIcon />}
        </button>
        <Link to={`/jobs/${job.id}`} className="btn" aria-label={`Edit ${job.name}`}>
          Edit
        </Link>
      </div>
    </div>
  )
}
