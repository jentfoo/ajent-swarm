import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { useNavigate } from 'react-router'

import { childEnded } from '../api/types'
import type { SessionStatus } from '../api/types'
import { Toasts } from '../hooks/Toasts'
import { useArmedConfirm } from '../hooks/useArmedConfirm'
import { useGroupWrites } from '../hooks/useGroupWrites'
import { groupPaletteIndexes, groupSwatchStyle } from '../ui/groups'
import { useSessionNamer } from '../session/useSessionLabel'
import { useSessionGroup } from '../session/useSessionGroup'
import { useSwarm } from '../providers/swarm'

// GroupFields is the one group management body every surface shares: name,
// color and the member list over the editor, the single-session join picker
// beside them, and removal and dissolution behind armed confirms. An
// ungrouped session opens straight onto the picker, and a group dissolved
// elsewhere mid-edit falls back to it too. Desktop mounts it in a modal,
// phones in a bottom sheet.
export function GroupFields({
  sessionId,
  onClose,
}: {
  sessionId: string
  onClose: () => void
}): ReactElement {
  const navigate = useNavigate()
  const { sessions } = useSwarm()
  const nameFor = useSessionNamer()
  // every mutation lands through the shared write path: a refusal toasts
  // through its stack, a success refreshes this device's rows before done runs
  const { group: groupWith, rename, recolor, removeMember, dissolve, toasts } = useGroupWrites()
  const group = useSessionGroup(sessionId)
  const [mode, setMode] = useState<'manage' | 'pick'>(group === undefined ? 'pick' : 'manage')
  const managing = mode === 'manage' && group !== undefined

  // the name drafts locally and commits on blur or Enter, empty clears.
  // Adjusting during render re-seeds an untouched input from the server's
  // value, typed text keeps its draft until it commits
  const serverName = group?.groupName ?? ''
  const [nameSeed, setNameSeed] = useState(serverName)
  const [nameDraft, setNameDraft] = useState(nameSeed)
  // the value last sent on the wire: Enter and the blur that follows it
  // commit one write, not two, until the server lands the new value. A
  // refusal clears it, so the same text can ride again
  const lastCommitted = useRef<string | undefined>(serverName)
  useEffect(() => {
    lastCommitted.current = serverName // the server caught up with the last commit
  }, [serverName])
  if (serverName !== nameSeed) {
    setNameSeed(serverName)
    if (nameDraft === nameSeed) setNameDraft(serverName)
  }

  // members read straight off the listing, so one outside the roster window
  // never lists while the group's facts still fold onto the rows that remain
  const groupId = group?.groupId
  const members = useMemo(
    () => (groupId === undefined ? [] : sessions.filter((s) => s.groupId === groupId)),
    [sessions, groupId],
  )

  const commitName = () => {
    const next = nameDraft.trim()
    setNameDraft(next)
    // an unchanged commit never rides the wire, clearing included, and a
    // blur following an Enter commit sends nothing twice
    if (next === lastCommitted.current || groupId === undefined) return
    lastCommitted.current = next
    // the refusal frees the same text, but only this attempt's record: a
    // newer commit's value stays put
    void rename(groupId, next).then((landed) => {
      if (landed || lastCommitted.current !== next) return
      lastCommitted.current = undefined
    })
  }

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
    groupWith(sessionId, [target.sessionId], () => setMode('manage'))
  }

  const openMember = (memberId: string) => {
    onClose()
    navigate(`/s/${encodeURIComponent(memberId)}`)
  }

  const removeConfirm = useArmedConfirm(() => removeMember(sessionId, onClose))
  // dissolution destroys every membership, so it arms like stop
  const dissolveConfirm = useArmedConfirm(() => {
    if (groupId !== undefined) dissolve(groupId, onClose)
  })

  return (
    <div className="group-fields">
      {managing ? (
        <>
          <label>
            Name
            <input
              value={nameDraft}
              maxLength={60}
              placeholder="Optional name"
              onChange={(ev) => setNameDraft(ev.target.value)}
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
                onChange={() => groupId !== undefined && recolor(groupId, index)}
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
      <Toasts {...toasts} />
    </div>
  )
}
