import { createContext, useContext, useLayoutEffect, useMemo, useRef } from 'react'
import type { ReactNode } from 'react'

import { barrierHold } from './barrierHold'
import { MarkdownBlock } from './MarkdownBlock'
import { ToolCallCard, SubAgentChips } from './ToolCallCard'
import { capRows, subAgentRows } from './subAgents'
import { useRafThrottled } from '../hooks/useRafThrottled'
import { useAgentJobsListing } from './useAgentJobs'
import type { LiveTurn } from '../state/eventApplier'
import type { ActivityRow } from '../api/types'

// LiveStreamBlock is the pinned streaming row: one in-flight turn fed by
// rAF-batched buffers so transcript rows never re-render per delta. It paints
// through the same markdown pipeline the committed entry will, so the handoff
// at turn end swaps nothing visibly. Sub-agent jobs stream as live chips above
// it, the one full list, a waiting poll card shows its own job's state line.
// agentJobs carries the pull listing: record status, elapsed and stop.
// While a dialog holds the turn, calls queued behind the gated one wait (see
// barrierHold) so the dialog's answer reads against that one action, and the
// gated edit card itself drops its op preview: the full-file diff rides above
// the dialog, an unnumbered fragment copy would only repeat it. The block is
// a named group, so a reader can tell the streaming row from committed history
// without a live region narrating every delta.
// LiveThinkingContext carries the thinking panel's toggle up to the applier,
// the one action the panel reports. SessionBody provides it; nothing else
// sits between.
const LiveThinkingContext = createContext<((open: boolean) => void) | undefined>(undefined)

export function LiveThinkingProvider({
  onToggle,
  children,
}: {
  onToggle: (open: boolean) => void
  children: ReactNode
}) {
  return <LiveThinkingContext.Provider value={onToggle}>{children}</LiveThinkingContext.Provider>
}

export function LiveStreamBlock({
  live,
  activity,
  dialogOpen = false, // an open dialog holds the turn at the gated call
}: {
  live: LiveTurn
  activity?: ActivityRow[]
  dialogOpen?: boolean
}) {
  const agentJobs = useAgentJobsListing()
  const onThinkingToggle = useContext(LiveThinkingContext)
  const current = useRafThrottled(live)
  const held = barrierHold(current.tools, dialogOpen)
  // One derivation per activity commit: the rAF buffer repaints text and
  // tools per frame, the rows and chips only move when activity does.
  const { subs, chips } = useMemo(() => {
    const subs = subAgentRows(activity)
    return { subs, chips: capRows(subs) }
  }, [activity])
  return (
    <div className="live-block" role="group" aria-label="Live stream">
      <span className="block-role">live{current.model ? ` · ${current.model}` : ''}</span>
      <SubAgentChips rows={chips.rows} overflow={chips.overflow} jobs={agentJobs} />
      {current.thinking !== '' && (
        <LiveThinking
          text={current.thinking}
          open={current.thinkingOpen}
          onUserToggle={onThinkingToggle}
        />
      )}
      {current.text !== '' && <MarkdownBlock text={current.text} />}
      {/* the cards read the listing through SessionBody's provider above */}
      {held.shown.map((tool) => (
        <ToolCallCard key={tool.id} call={tool} agents={subs} gated={tool.id === held.gatedId} />
      ))}
      {held.held > 0 && (
        <p className="held-calls">
          +{held.held} tool {held.held === 1 ? 'call' : 'calls'} held until the dialog is answered
        </p>
      )}
    </div>
  )
}

// LiveThinking renders the panel uncontrolled: manual toggles survive every
// render, and only a flip of the applier's intent is written through (mount
// seeding, end-of-thinking collapse), so React never rewrites a value the
// user clicked. The click event lands before the native toggle's default
// action, which is why the reported state is the pre-click value inverted.
function LiveThinking({
  text,
  open,
  onUserToggle,
}: {
  text: string
  open: boolean
  onUserToggle?: (open: boolean) => void
}) {
  const ref = useRef<HTMLDetailsElement>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (el && el.open !== open) el.open = open
  }, [open])

  return (
    <details ref={ref} className="thinking">
      <summary onClick={() => onUserToggle?.(!(ref.current?.open ?? false))}>thinking…</summary>
      <div className="muted thinking-text">{text}</div>
    </details>
  )
}
