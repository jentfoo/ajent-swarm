import { useMemo } from 'react'
import type { ReactElement } from 'react'
import { useNavigate } from 'react-router'

import { childEnded } from '../api/types'
import type { SessionStatus } from '../api/types'
import { Toasts } from '../hooks/Toasts'
import { useArmedConfirm } from '../hooks/useArmedConfirm'
import { groupPaletteIndexes, groupSwatchStyle } from '../ui/groups'
import { useSessionNamer } from '../session/useSessionLabel'
import { useSwarm } from '../providers/swarm'
import type { GroupEditor } from './useGroupEditor'

// GroupFields is the one group management body every surface shares: name,
// color and the member list over the editor, the single-session join picker
// beside them, and removal and dissolution behind armed confirms. An
// ungrouped session opens straight onto the picker, and a group dissolved
// elsewhere mid-edit falls back to it too. The editor state rides in from the
// draft surface above the shells, so a breakpoint swap re-renders this body
// without dropping a typed name. Desktop mounts it in a modal, phones in a
// bottom sheet.
export function GroupFields({
  sessionId,
  editor,
  onClose,
}: {
  sessionId: string
  editor: GroupEditor
  onClose: () => void
}): ReactElement {
  const navigate = useNavigate()
  const { sessions } = useSwarm()
  const nameFor = useSessionNamer()
  const { group, mode, setMode, name, setName, commitName, writes } = editor
  const managing = mode === 'manage' && group !== undefined

  // members read straight off the listing, so one outside the roster window
  // never lists while the group's facts still fold onto the rows that remain
  const groupId = group?.groupId
  const members = useMemo(
    () => (groupId === undefined ? [] : sessions.filter((s) => s.groupId === groupId)),
    [sessions, groupId],
  )

  // every other live session may be picked, ended ones never list and ones
  // already inside the managed group have nothing to add. Ungrouped, the
  // anchor holds no group so every other live session stays a candidate
  const candidates = useMemo(
    () =>
      sessions.filter(
        (s) =>
          s.sessionId !== sessionId &&
          !childEnded(s.state) &&
          (groupId === undefined || s.groupId !== groupId),
      ),
    [sessions, sessionId, groupId],
  )

  const pick = (target: SessionStatus) => {
    // this session anchors, so an add moves only the picked session into the
    // one being managed; ungrouped, it joins the picked session's group
    // instead. The body returns to the editor over whatever group now holds
    writes.group(sessionId, [target.sessionId], () => setMode('manage'))
  }

  const openMember = (memberId: string) => {
    onClose()
    navigate(`/s/${encodeURIComponent(memberId)}`)
  }

  const removeConfirm = useArmedConfirm(() => writes.removeMember(sessionId, onClose))
  // dissolution destroys every membership, so it arms like stop
  const dissolveConfirm = useArmedConfirm(() => {
    if (groupId !== undefined) writes.dissolve(groupId, onClose)
  })

  return (
    <div className="group-fields">
      {managing ? (
        <>
          <label>
            Name
            <input
              value={name}
              maxLength={60}
              placeholder="Optional name"
              onChange={(ev) => setName(ev.target.value)}
              onBlur={commitName}
              onKeyDown={(ev) => {
                if (ev.key !== 'Enter') return
                ev.preventDefault()
                commitName()
              }}
            />
          </label>
          <div role="radiogroup" aria-label="Group color" className="group-swatches">
            {groupPaletteIndexes.map((index) => (
              <input
                key={index}
                type="radio"
                name="group-color"
                className="group-swatch"
                style={groupSwatchStyle(index)}
                aria-label={`Color ${index}`}
                title={`Color ${index}`}
                checked={group?.groupColor === index}
                onChange={() => groupId !== undefined && writes.recolor(groupId, index)}
              />
            ))}
          </div>
          <h3 className="section-title">Members ({members.length})</h3>
          {members.length === 0 ? (
            <p className="muted">No listed members yet.</p>
          ) : (
            <div className="group-rows" role="list" aria-label="Group members">
              {members.map((member) => (
                // role=listitem rides a wrapper so the button keeps native semantics
                <div role="listitem" key={`${member.sessionId}:${member.pid ?? 0}`}>
                  <button
                    type="button"
                    className="group-row"
                    onClick={() => openMember(member.sessionId)}
                  >
                    {nameFor(member.sessionId)}
                  </button>
                </div>
              ))}
            </div>
          )}
          <button type="button" onClick={() => setMode('pick')}>
            Add sessions…
          </button>
          <div className="group-actions">
            <button
              type="button"
              className={`danger${removeConfirm.armed ? ' armed' : ''}`}
              onClick={removeConfirm.onClick}
              onBlur={removeConfirm.onBlur}
            >
              {removeConfirm.armed ? 'Remove?' : 'Remove this session from group'}
            </button>
            <button
              type="button"
              className={`danger${dissolveConfirm.armed ? ' armed' : ''}`}
              onClick={dissolveConfirm.onClick}
              onBlur={dissolveConfirm.onBlur}
            >
              {dissolveConfirm.armed ? 'Dissolve?' : 'Dissolve group'}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="muted">Pick a session to group with {nameFor(sessionId)}:</p>
          {candidates.length === 0 ? (
            <p className="muted">No other live sessions.</p>
          ) : (
            <div className="group-rows" role="list" aria-label="Sessions to join">
              {candidates.map((candidate) => (
                <div role="listitem" key={`${candidate.sessionId}:${candidate.pid ?? 0}`}>
                  <button type="button" className="group-row" onClick={() => pick(candidate)}>
                    {/* the trailing space keeps one readable line for assistive
                        tech while the flex row spreads name and copy apart */}
                    {`${nameFor(candidate.sessionId)} `}
                    {/* the candidate's own group rides beside, naming what a
                        join moves it out of */}
                    <span className="muted">
                      {`· ${
                        candidate.groupName ??
                        (candidate.groupId !== undefined ? 'unnamed group' : 'no group')
                      }`}
                    </span>
                  </button>
                </div>
              ))}
            </div>
          )}
          {/* only a session that holds a group has an editor to go back to */}
          {group !== undefined && (
            <button type="button" onClick={() => setMode('manage')}>
              Back to group
            </button>
          )}
        </>
      )}
      <Toasts {...writes.toasts} />
    </div>
  )
}
