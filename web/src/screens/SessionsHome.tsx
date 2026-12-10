import { useCallback, useMemo, useState } from 'react'
import type { DragEvent, FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'

import { ChildState, childEnded } from '../api/types'
import type { SessionStatus } from '../api/types'
import { useArmedConfirm } from '../hooks/useArmedConfirm'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { useLaunchFacts } from '../hooks/useLaunchFacts'
import { useLaunchForm, type LaunchTarget } from '../hooks/useLaunchForm'
import { useResume } from '../hooks/useResume'
import { useStop } from '../hooks/useStop'
import { useSwarm } from '../providers/swarm'
import { useAuth } from '../providers/auth'
import { useWorkspace } from '../providers/workspace'
import { AgentSettingsMenu } from '../session/AgentSettingsMenu'
import { SessionContextMenu, useSessionMenu } from '../session/SessionContextMenu'
import { RenameControl } from '../session/RenameControl'
import { StatusBadge } from '../session/StatusBadge'
import { OneshotBadge } from '../session/OneshotBadge'
import { displayName, shortID } from '../session/names'
import { sessionBusy } from '../state/eventApplier'
import { sessionDrag, useSessionDrag } from '../ui/dndContext'
import { describeStop, instanceKey, urgencyRank } from '../workspace/attention'
import { GroupDot } from '../ui/GroupDot'
import { groupColorStyle, groupMemberCounts } from '../ui/groups'
import { ListFilter } from '../ui/ListFilter'
import { matchesQuery, normalizeQuery } from '../ui/textMatch'
import { ModelSelect, WorkspaceSelect } from '../ui/LaunchFormFields'
import { Toasts } from '../hooks/Toasts'
import { useGroupWrites } from '../hooks/useGroupWrites'

type SessionStateFilter = 'all' | 'needs-input' | 'running' | 'ended'

// no-match copy per state choice; 'all' never empties the grid on its own
const stateEmptyCopy: Record<SessionStateFilter, string> = {
  all: '',
  'needs-input': 'No sessions need input.',
  running: 'No sessions are running.',
  ended: 'No ended sessions.',
}

// SessionsHome is the live instance grid: state, workspace and seat badges
// beside quick actions per session, with a compact launch panel. Checkboxes
// multi-select sessions for tiling and for the context menu's bulk actions, an
// exited card stays listed with one-click resume and every live card keeps its
// explicit stop. The text and state filters and the urgency-first sort narrow
// the grid locally only: hidden cards keep their selection, selection rides
// the full roster.
export default function SessionsHome() {
  const { sessions, sessionsLoaded } = useSwarm()
  const auth = useAuth()
  const home = auth.home
  // the rail's attention model, read by the state filter and the urgency sort
  const { needs, waiting, working } = useWorkspace()
  useDocumentTitle('Sessions')
  const [launching, setLaunching] = useState(false)
  // selection is by row key, Open workspace tiles them directly
  const [selected, setSelected] = useState<string[]>([])
  // local view state: the grid narrows, selection and actions never do
  const [filter, setFilter] = useState('')
  const [stateFilter, setStateFilter] = useState<SessionStateFilter>('all')
  const [urgencyFirst, setUrgencyFirst] = useState(false)
  const navigate = useNavigate()
  // grouping writes report through their own stack like the rail's drops
  const { group: groupWrite, toasts } = useGroupWrites()

  // selection keys ride instance identity and read through the live roster:
  // an instance that vanished prunes its key from every read, so it can never
  // tile or read as still selected
  const selectedKeys = useMemo(() => {
    if (selected.length === 0) return selected
    const live = new Set(sessions.map((s) => instanceKey(s.sessionId, s.pid)))
    return selected.filter((key) => live.has(key))
  }, [selected, sessions])

  // the selection's session ids, twins collapsed: a context menu opened over
  // a selected card acts on every selected session, and one id per session
  // keeps a twin from naming its row twice
  const selectedSessionIds = useMemo(() => {
    const idsOf = new Map(sessions.map((s) => [instanceKey(s.sessionId, s.pid), s.sessionId]))
    return [
      ...new Set(
        selectedKeys.map((key) => idsOf.get(key)).filter((id): id is string => id !== undefined),
      ),
    ]
  }, [selectedKeys, sessions])

  const query = normalizeQuery(filter)

  // digest items by instance key; a row the digest has not reached yet has no entry
  const itemsByKey = useMemo(
    () =>
      new Map(
        [...needs, ...waiting, ...working].map((item) => [
          instanceKey(item.sessionId, item.pid),
          item,
        ]),
      ),
    [needs, waiting, working],
  )

  const visible = useMemo(() => {
    const itemOf = (s: SessionStatus) => itemsByKey.get(instanceKey(s.sessionId, s.pid))
    const matched = sessions.filter((s) => {
      // the group name matches beside the row's own facts
      if (
        !matchesQuery(query, displayName(s, home), s.sessionId, s.model, s.workspace, s.groupName)
      ) {
        return false
      }
      const item = itemOf(s)
      switch (stateFilter) {
        case 'needs-input':
          // the digest kind wins: an acked dialog still counts open on the listing
          return item !== undefined ? item.kind === 'needs-input' : s.openInteractions > 0
        case 'running':
          return sessionBusy(s)
        case 'ended':
          return childEnded(s.state)
        default:
          return true
      }
    })
    if (!urgencyFirst) return matched
    const rank = (s: SessionStatus) => urgencyRank(childEnded(s.state), itemOf(s))
    // stable sort: roster order holds inside a rank
    return matched.sort((a, b) => rank(a) - rank(b))
  }, [sessions, query, home, stateFilter, urgencyFirst, itemsByKey])

  // Select all visible adds these keys to the selection, hidden rows keep theirs
  const visibleKeys = visible.map((s) => instanceKey(s.sessionId, s.pid))
  const canSelectVisible = visibleKeys.some((key) => !selectedKeys.includes(key))
  const selectVisible = () => setSelected((sel) => [...new Set([...sel, ...visibleKeys])])
  const clearFilters = () => {
    setFilter('')
    setStateFilter('all')
  }

  // sessions listed twice carry a pid badge so the cards stay tellable apart
  const twinIds = useMemo(() => {
    const seen = new Set<string>()
    const twins = new Set<string>()
    for (const s of sessions) {
      if (seen.has(s.sessionId)) twins.add(s.sessionId)
      seen.add(s.sessionId)
    }
    return twins
  }, [sessions])

  // the roster feeds the member counts unnamed dots report
  const groupCounts = useMemo(() => groupMemberCounts(sessions), [sessions])

  const toggleSelected = useCallback((key: string) => {
    setSelected((sel) => (sel.includes(key) ? sel.filter((k) => k !== key) : [...sel, key]))
  }, [])

  // With a selection the workspace opens tile mode seeded with exactly those
  // sessions, without one it lands in the focused workspace as usual. Twin
  // rows repeat their session id so both tile.
  const openWorkspace = () => {
    if (selectedKeys.length > 0) {
      const idsOf = new Map(sessions.map((s) => [instanceKey(s.sessionId, s.pid), s.sessionId]))
      const ids = selectedKeys
        .map((k) => idsOf.get(k))
        .filter((id): id is string => id !== undefined)
        .map(encodeURIComponent)
      navigate(`/tile?open=${ids.join(',')}`)
      setSelected([])
      return
    }
    navigate('/focused')
  }

  return (
    <>
      <div className="session-header">
        <h1 className="page-title">Sessions</h1>
        <span className="spacer" style={{ flex: 1 }} />
        {canSelectVisible && (
          <button type="button" onClick={selectVisible}>
            Select all visible
          </button>
        )}
        {selectedKeys.length > 0 && (
          <>
            <span className="muted">{selectedKeys.length} selected</span>
            <button type="button" className="accent" onClick={() => setSelected([])}>
              Clear selection
            </button>
          </>
        )}
        <button type="button" onClick={openWorkspace}>
          {selectedKeys.length > 0 ? `Tile ${selectedKeys.length} selected` : 'Open workspace'}
        </button>
        <button type="button" onClick={() => setLaunching((v) => !v)}>
          {launching ? 'Close' : 'Launch session'}
        </button>
      </div>

      {launching && <LaunchPanel home={home} />}

      {sessions.length > 0 && (
        <div className="list-filter-row">
          <ListFilter
            label="Filter sessions"
            value={filter}
            onChange={setFilter}
            hotkey
            resultCount={`${visible.length} of ${sessions.length} sessions`}
          />
          <select
            value={stateFilter}
            aria-label="Filter by state"
            onChange={(ev) => setStateFilter(ev.target.value as SessionStateFilter)}
          >
            <option value="all">All</option>
            <option value="needs-input">Needs input</option>
            <option value="running">Running</option>
            <option value="ended">Ended</option>
          </select>
          <label className="toggle-row">
            <input
              type="checkbox"
              checked={urgencyFirst}
              onChange={(ev) => setUrgencyFirst(ev.target.checked)}
            />
            Urgency first
          </label>
        </div>
      )}

      {/* the roster has not committed yet: loading reads truthfully instead
          of claiming an empty fleet */}
      {!sessionsLoaded ? (
        <p className="muted" role="status" aria-busy="true">
          Loading sessions…
        </p>
      ) : sessions.length === 0 ? (
        <p className="muted">
          No live sessions. Launch one or start <code>ajent --serve</code> yourself.
        </p>
      ) : visible.length === 0 ? (
        <p className="muted">
          {query !== '' ? `No sessions match “${filter.trim()}”.` : stateEmptyCopy[stateFilter]}{' '}
          <button type="button" onClick={clearFilters}>
            Clear filters
          </button>
        </p>
      ) : (
        <div className="grid">
          {visible.map((s) => {
            const key = instanceKey(s.sessionId, s.pid)
            return (
              <SessionCard
                key={key}
                status={s}
                home={home}
                twin={twinIds.has(s.sessionId)}
                groupCounts={groupCounts}
                selected={selectedKeys.includes(key)}
                onSelect={() => toggleSelected(key)}
                // only a selected card's menu speaks for the whole selection
                bulkIds={selectedKeys.includes(key) ? selectedSessionIds : undefined}
                onGroup={groupWrite}
              />
            )
          })}
        </div>
      )}
      <Toasts {...toasts} />
    </>
  )
}

// SessionCard is one grid tile: label with a rename control, badges and the
// quick actions. Renaming writes swarm's stored display title only. A held
// drag onto another card groups them, the dropped-on card anchors like every
// surface's drop; ended cards neither lift nor take a drop.
function SessionCard({
  status: s,
  home,
  twin,
  groupCounts,
  selected,
  onSelect,
  bulkIds,
  onGroup,
}: {
  status: SessionStatus
  home?: string
  twin: boolean // another live row serves the same session id
  groupCounts: ReadonlyMap<string, number> // unnamed dots' member counts
  selected: boolean
  onSelect: () => void
  bulkIds?: readonly string[] // the whole selection, only when this card is in it
  onGroup: (anchorId: string, draggedId: string) => void
}) {
  const stateClass = s.state === ChildState.Online ? 'ok' : childEnded(s.state) ? 'danger' : 'warn'
  const label = displayName(s, home)
  const ended = childEnded(s.state)
  // the card's story line: the exit note once ended, else the last turn's end
  // in the shared rail vocabulary
  const detail = ended
    ? (s.detail ?? '')
    : s.lastStopErr
      ? `last turn failed: ${s.lastStopErr}`
      : s.lastStop
        ? describeStop(s.lastStop, undefined)
        : ''
  // known facts only: no placeholder when the model or workspace is missing
  const tail = s.workspace?.split('/').filter(Boolean).pop()
  const facts = [s.model, tail].filter(Boolean).join(' · ')

  const { menu, openSessionMenu, closeSessionMenu } = useSessionMenu()
  // the dot opens the shared group editor through the provider's draft
  const { setGroupDraft } = useWorkspace()
  // card drops share the rail's gesture: a drag never marks its own card and
  // an ended card takes no drop, the switcher's canDrop rule again
  const { dragging } = useSessionDrag()
  const [groupOver, setGroupOver] = useState(false)
  const droppable = !ended && dragging !== null && dragging !== s.sessionId

  const onCardDragStart = (ev: DragEvent<HTMLDivElement>) => {
    // inner controls own their gestures: a checkbox or link press never starts
    // a card drag
    if (ev.target !== ev.currentTarget) return
    ev.dataTransfer.setData('text/plain', s.sessionId) // Firefox drags need data
    ev.dataTransfer.effectAllowed = 'link'
    sessionDrag.begin(s.sessionId)
  }

  const onCardDrop = (ev: DragEvent<HTMLDivElement>) => {
    if (!droppable || dragging === null) return
    ev.preventDefault()
    // the dropped-on card anchors, the dragged session joins its group
    onGroup(s.sessionId, dragging)
    setGroupOver(false)
    sessionDrag.end()
  }

  return (
    <div
      className={`card session-card ${ended ? 'ended' : ''} ${
        s.groupId !== undefined ? 'grouped' : ''
      } ${groupOver ? 'group-target' : ''}`}
      style={groupColorStyle(s.groupId, s.groupColor)}
      draggable={!ended}
      onDragStart={onCardDragStart}
      onDragEnd={() => {
        setGroupOver(false)
        sessionDrag.end()
      }}
      onDragOver={(ev) => {
        if (!droppable) return
        ev.preventDefault()
        ev.dataTransfer.dropEffect = 'link'
        setGroupOver(true)
      }}
      onDragLeave={(ev) => {
        // crossing into a child control is not leaving the card, like the rail
        if (groupOver && !ev.currentTarget.contains(ev.relatedTarget as Node)) setGroupOver(false)
      }}
      onDrop={onCardDrop}
      onContextMenu={(ev) => openSessionMenu(ev, s.sessionId, bulkIds)}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.4em' }}>
        <input
          type="checkbox"
          aria-label={`Select ${label}${twin ? ` (pid ${s.pid ?? 0})` : ''} for tiling`}
          checked={selected}
          onChange={onSelect}
        />
        {/* the group dot sits between the checkbox and the name */}
        {s.groupId !== undefined && (
          <GroupDot
            name={s.groupName}
            members={groupCounts.get(s.groupId) ?? 1}
            onOpen={() => setGroupDraft({ sessionId: s.sessionId })}
          />
        )}
        {s.name ? (
          <>
            {/* the link stands its native drag down, so a press on the name
                lifts the card like anywhere else on it */}
            <Link to={`/s/${encodeURIComponent(s.sessionId)}`} draggable={false}>
              {label}
            </Link>{' '}
            <span className="muted mono">{shortID(s.sessionId)}</span>
          </>
        ) : (
          <Link
            to={`/s/${encodeURIComponent(s.sessionId)}`}
            title={s.workspace ?? s.sessionId}
            draggable={false}
          >
            {label}
          </Link>
        )}
        <RenameControl sessionId={s.sessionId} label={label} />
      </div>{' '}
      <div className="chips">
        <span className={`badge ${stateClass}`}>{s.state}</span>
        {twin && <span className="badge">pid {s.pid ?? 0}</span>}
        {s.spawnedBy === 'swarm' && <span className="badge accent">swarm</span>}
        {/* ended or alive, the mark stays */}
        {s.oneshot === true && <OneshotBadge />}
        {/* a held seat means a takeover is needed; the free default stays quiet */}
        {s.seatHeld && (
          <span className={s.seatOurs ? 'badge accent' : 'badge warn'}>
            seat: {s.seatHolder || 'held'}
          </span>
        )}
        {s.openInteractions > 0 && (
          <span className="badge danger">{s.openInteractions} need input</span>
        )}
        {s.running ? (
          <span className="badge accent">running</span>
        ) : s.idle && s.state === ChildState.Online ? (
          <span className="badge">idle</span>
        ) : null}
        {/* chain links ride the listing fields, so a card badges without the
            digest, through the shared badge copy */}
        {(s.chainedOn !== undefined || s.deliveringTo !== undefined) && (
          <StatusBadge status="chained" />
        )}
      </div>
      {facts && (
        <p className="muted" style={{ margin: '0.2em 0' }}>
          {facts}
        </p>
      )}
      {/* exits are never mysterious: the detail line and last-stop reason sit here */}
      {detail && (
        <p className="muted card-detail" style={{ margin: '0.2em 0' }}>
          {detail}
        </p>
      )}
      <ActionsBar status={s} />
      <SessionContextMenu menu={menu} onClose={closeSessionMenu} />
    </div>
  )
}

// ActionsBar holds the quick actions: open, agent settings and stop for live
// cards, resume for ended ones. The settings menu edits this card's session,
// so no separate picker is needed anywhere. A live one-shot keeps Open alone:
// it exits with its turn and serves no settings verb.
function ActionsBar({ status: s }: { status: SessionStatus }) {
  const ended = childEnded(s.state)
  const oneshot = s.oneshot === true
  return (
    <div style={{ display: 'flex', gap: '0.5em', marginTop: '0.4em', flexWrap: 'wrap' }}>
      <Link to={`/focused?session=${encodeURIComponent(s.sessionId)}`} className="btn">
        Open
      </Link>
      {ended ? (
        <ResumeButton status={s} />
      ) : (
        <>
          {!oneshot && <StopButton sessionId={s.sessionId} />}
          {!oneshot && <AgentSettingsMenu sessionId={s.sessionId} />}
        </>
      )}
    </div>
  )
}

// StopButton is the explicit exit control on every live card, armed before
// it fires: the first click asks "Stop?", a second within the window stops.
function StopButton({ sessionId }: { sessionId: string }) {
  const { stop, stoppingId, error } = useStop()
  const confirm = useArmedConfirm(() => void stop(sessionId), { disabled: stoppingId !== null })

  return (
    <>
      <button
        type="button"
        className={`danger${confirm.armed ? ' armed' : ''}`}
        onClick={confirm.onClick}
        onBlur={confirm.onBlur}
        disabled={stoppingId !== null}
      >
        {confirm.armed ? 'Stop?' : 'Stop'}
      </button>
      {error && <span className="error-text">{error}</span>}
    </>
  )
}

// ResumeButton relaunches an exited swarm child by its session id through the
// shared resume path, the same headless `--resume id` launch uses.
function ResumeButton({ status: s }: { status: SessionStatus }) {
  const { resume, resumingId, error } = useResume()

  if (!s.workspace) return null // resume needs the working directory back

  return (
    <>
      <button
        type="button"
        className="primary"
        disabled={resumingId !== null}
        onClick={() => void resume(s.workspace!, s.sessionId)}
      >
        Resume
      </button>
      {error && <span className="error-text">{error}</span>}
    </>
  )
}

function LaunchPanel({ home }: { home?: string }) {
  const navigate = useNavigate()
  // One launch-facts source: workspaces from live and saved sessions, the
  // deduped model listing and the saved rows the resume target matches against.
  const { saved, models, workspaceOptions } = useLaunchFacts()
  // the most recent known workspace seeds the form once options exist
  const form = useLaunchForm(workspaceOptions)

  // No mode picker: an empty target launches new, a saved-session id resumes
  // it, anything else is a create-or-resume session name.
  const [target, setTarget] = useState('')
  const launchTarget = useCallback((): LaunchTarget => {
    const t = target.trim()
    if (t === '') return { mode: 'new' }
    const savedHit = saved.find((row) => row.id === t)
    if (savedHit !== undefined) return { mode: 'resume', target: savedHit.target }
    return { mode: 'session', target: t }
  }, [target, saved])

  const submit = async (ev: FormEvent) => {
    ev.preventDefault()
    const res = await form.launch(launchTarget())
    if (res !== null) navigate(`/s/${encodeURIComponent(res.sessionId)}`)
  }

  return (
    <form className="card" onSubmit={submit} style={{ marginBottom: '1em' }}>
      <WorkspaceSelect form={form} workspaceOptions={workspaceOptions} home={home} />
      <div style={{ display: 'flex', gap: '0.5em', flexWrap: 'wrap' }}>
        <label>
          Session id or name (optional)
          <input
            placeholder="empty starts a new session"
            value={target}
            onChange={(ev) => setTarget(ev.target.value)}
          />
        </label>
        <ModelSelect form={form} models={models} />
      </div>
      {form.error && <p className="error-text">{form.error}</p>}
      <button className="primary" type="submit" disabled={form.busy}>
        Launch
      </button>
    </form>
  )
}
