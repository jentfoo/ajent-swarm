import type { ReactElement, ReactNode } from 'react'

import { useNow } from '../hooks/useNow'
import { relativeTime, tildePath } from '../lib/format'
import { useAuth } from '../providers/auth'
import { useAttention, useDrafts } from '../providers/workspace'
import type { AttentionItem } from '../state/attention'
import { CheckIcon } from '../ui/icons'
import { GroupDot } from '../ui/GroupDot'
import { OneshotBadge } from './OneshotBadge'
import { StatusBadge } from './StatusBadge'
import type { SessionBadge } from '../state/attention'

// RowGroup is the group facts one dotted row renders: the dot opens the shared
// group editor for its session.
interface RowGroup {
  name?: string
  members: number
}

interface SessionRowFactsProps {
  sessionId: string
  label: string
  status: SessionBadge | 'ended'
  // the plain reason line; `chain`, when set, leads instead of it
  reason?: string
  chain?: string
  since?: number
  workspace?: string
  group?: RowGroup
  variant: 'rail' | 'switcher'
  // the variant's own badges between the status and the one-shot glyph
  badges?: ReactNode
  // the one-shot glyph, alive and ended rows alike
  oneshot?: boolean
  // trailing content on the reason line, ahead of the check-off
  trailing?: ReactNode
  // the rename control beside the name, desktop rows only
  nameTrailing?: ReactNode
  // the check-off control, rendered on the reason line when given
  checkOff?: ReactNode
  // a rail working row names its wait instead of an empty reason
  working?: boolean
}

// SessionRowFacts is the row content the focus rail and the mobile switcher
// share: group dot, name, status badges, the wait age, the workspace path and
// the reason line with its trailing actions. `variant` selects the rail-* or
// switch-* class prefix; the path, wait and check-off classes stay shared.
// Each surface keeps its own gestures and row wrapper.
export function SessionRowFacts({
  sessionId,
  label,
  status,
  reason,
  chain,
  since,
  workspace,
  group,
  variant,
  badges,
  oneshot,
  trailing,
  nameTrailing,
  checkOff,
  working = false,
}: SessionRowFactsProps): ReactElement {
  const { home } = useAuth()
  const { setGroupDraft } = useDrafts()
  const prefix = variant === 'rail' ? 'rail' : 'switch'
  // the chain role leads the reason line: a chained follow-up names its
  // parent, the shared derivation the desktop rail reads too
  const line = chain ?? reason ?? ''

  const facts = (
    <>
      {/* the shared badge derivation: a chained wait outranks plain waiting,
          so queued follow-up sessions never read as idle */}
      <StatusBadge status={status} />
      {badges}
      {/* the glyph alone fits the row, ended or alive */}
      {oneshot === true && <OneshotBadge compact />}
      <WaitAge since={since} />
    </>
  )

  return (
    <>
      <span className={`${prefix}-top`}>
        {group !== undefined && (
          <GroupDot
            name={group.name}
            members={group.members}
            onOpen={() => setGroupDraft({ sessionId })}
          />
        )}
        <span className={`${prefix}-name`}>{label}</span>
        {nameTrailing}
        {variant === 'rail' ? <span className="rail-meta">{facts}</span> : facts}
      </span>
      {/* the path sub-line mirrors the desktop rail row: full tilde-folded
          workspace, hover title carries the absolute directory */}
      {workspace && (
        <span className="rail-path muted" title={workspace}>
          {tildePath(workspace, home)}
        </span>
      )}
      <span className={`${prefix}-bottom`}>
        {variant === 'rail' ? (
          <span className="rail-reason">{line || (working ? 'working…' : '')}</span>
        ) : (
          line !== '' && <span className="muted switch-reason">{line}</span>
        )}
        {trailing}
        {checkOff}
      </span>
    </>
  )
}

// WaitAge is the state's age beside the status badge, one shared rendering so
// the rail and the switcher read the same relative copy. It keeps its own
// clock so the tick re-renders this span alone, never the row around it, and
// a row without a wait holds no timer at all.
function WaitAge({ since }: { since: number | undefined }): ReactElement | null {
  // since=0 is a row without a wait stamp
  const waiting = since !== undefined && since > 0
  const now = useNow(15_000, waiting)
  if (!waiting) return null
  return <span className="muted rail-wait">{relativeTime(since, now, { bare: true })}</span>
}

// SessionCheckOff is the shared check-off control: one ack path, settled on
// every device.
export function SessionCheckOff({
  item,
  label,
}: {
  item: AttentionItem
  label: string
}): ReactElement {
  const { acknowledgeItem } = useAttention()
  return (
    <button
      type="button"
      className="rail-check icon-btn"
      aria-label={`Mark ${label} reviewed`}
      onClick={(ev) => {
        ev.stopPropagation()
        acknowledgeItem(item)
      }}
    >
      <CheckIcon />
    </button>
  )
}
