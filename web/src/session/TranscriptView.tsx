import { useCallback, useMemo, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'

import { useStableValue } from '../hooks/primitives/useStableValue'
import { usePullDown } from '../ui/usePullDown'

import { EntryBlock } from './EntryBlock'
import { FindSurface } from './FindSurface'
import { LiveStreamBlock } from './LiveStreamBlock'
import { DiffCard } from './DiffCard'
import { MarkdownBlock } from './MarkdownBlock'
import { useLoadOlderAnchored } from './useLoadOlderAnchored'
import { useStickToBottom } from './useStickToBottom'
import { findTargetClass, useTranscriptFind } from './useTranscriptFind'
import type { AppliedSessionState, DiffView } from '../state/eventApplier'
import type { LoadOlderResult } from '../stream/sessionStore'
import { deriveBlocks } from '../state/derive'

// pullDownPx is how far a downward drag may rubber-band at the very top of the
// history before the mobile pull-to-latest gesture fires.
const pullDownPx = 64

// TranscriptView renders the committed chain as a virtualized block list keyed
// by entry id, with each anchored diff riding its block's row, unanchored ones
// trailing beneath, and the pinned live stream at the bottom. Stick-to-bottom
// autoscroll disengages only on a user scroll up, a pill jumps back to the
// latest, relabeling `↓ New output` when transcript content arrived while the
// view sat unstuck. The session-local Find surface scrolls committed rows into
// view and marks the active hit's row. The wrapper is a named region: a
// landmark a reader can jump to that stays quiet while the virtualizer
// re-renders rows.
export function TranscriptView({
  state,
  loadOlder,
  pullDownToLatest = false, // mobile: rubber-band at the top jumps to latest
}: {
  state: AppliedSessionState
  loadOlder: () => Promise<LoadOlderResult>
  pullDownToLatest?: boolean
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)

  // Calls still painting live hide their committed twins until a carrier's
  // results fold and the buffer retires them: one card per call, not two.
  // Identity rides membership, not the tools array the applier swaps per event.
  const hideLiveToolIds = useHiddenToolIds(state.live)

  // Permit verdicts keyed by call id keep approval chips on committed cards
  // after the live buffer retires them. A verdict always attaches to a call
  // still painting live, so it joins only when that card retires.
  const verdicts = useVerdictChips(state.permitVerdicts, hideLiveToolIds)

  // Derivation re-runs only when the chain object, the hidden call membership
  // or a readable verdict moves: streamed tool deltas change none, so settled
  // history renders once through a whole chatty turn. The entries map mutates
  // in place with a stable identity, which is why the chain is the trigger.
  const blocks = useMemo(
    () => deriveBlocks(state.chain.ids, state.entries, hideLiveToolIds, verdicts),
    [state.chain, state.entries, hideLiveToolIds, verdicts],
  )

  // Diffs anchor to the block they arrived after, a card sits inside its row
  // wrapper so the virtualizer measures them together. Trailing holds the
  // pre-history case ('' anchor) plus anchors with no visible block, never
  // rewound-away history: the applier prunes those on branch changes.
  const { diffsByAnchor, trailingDiffs } = useMemo(() => {
    const visible = new Set(blocks.map((b) => b.id))
    const byAnchor = new Map<string, DiffView[]>()
    const trailing: DiffView[] = []
    for (const d of state.diffs) {
      if (!visible.has(d.afterId)) {
        trailing.push(d)
        continue
      }
      const anchored = byAnchor.get(d.afterId)
      if (anchored === undefined) byAnchor.set(d.afterId, [d])
      else anchored.push(d)
    }
    return { diffsByAnchor: byAnchor, trailingDiffs: trailing }
  }, [blocks, state.diffs])

  // TanStack Virtual returns unstable function values by design, the compiler
  // opt-out is documented upstream and safe with our row keys.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: blocks.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 72,
    overscan: 8,
    getItemKey: (i) => blocks[i].id,
  })

  const stick = useStickToBottom(scrollRef, contentRef, {
    contentRev: state.contentRev,
  })

  const find = useTranscriptFind(
    blocks,
    diffsByAnchor,
    // navigating off the tail disengages autoscroll; onScroll re-sticks when
    // a target lands back at the bottom, and a short transcript fires no
    // scroll event to do it
    useCallback(
      (_match, idx) => {
        stick.setStuck(false)
        virtualizer.scrollToIndex(idx, { align: 'center' })
        stick.onScroll()
      },
      [stick, virtualizer],
    ),
    useCallback(() => virtualizer.getVirtualItems()[0]?.index ?? 0, [virtualizer]),
  )

  const older = useLoadOlderAnchored({
    loadOlder,
    blocks,
    virtualizer,
    setStuck: stick.setStuck,
    settle: stick.onScroll,
  })

  // Pull-to-latest: while already at the top of history, dragging further down
  // is dead overscroll, exactly where a gesture cannot fight scrolling. The
  // shared pull gesture fires once it crosses the threshold mid-move.
  usePullDown(scrollRef, {
    threshold: pullDownPx,
    fire: 'threshold',
    enabled: pullDownToLatest,
    onPull: stick.jumpToLatest,
  })

  return (
    <div className="transcript-wrap" role="region" aria-label="Transcript">
      {!state.chain.rooted && state.chain.ids.length > 0 && (
        <>
          <p>
            <button
              type="button"
              className="load-older"
              onClick={older.load}
              disabled={older.pending}
            >
              {older.pending ? 'Loading older history…' : 'Load older history'}
            </button>
          </p>
          {older.error !== '' && <p className="error-text">{older.error}</p>}
        </>
      )}
      <div ref={scrollRef} className="transcript-scroll" onScroll={stick.onScroll}>
        <div ref={contentRef}>
          {blocks.length > 0 && (
            <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
              {virtualizer.getVirtualItems().map((item) => {
                const block = blocks[item.index]
                return (
                  <div
                    key={item.key}
                    data-index={item.index}
                    ref={virtualizer.measureElement}
                    className={
                      find.activeIdx >= 0 && find.matches[find.activeIdx].blockId === block.id
                        ? findTargetClass
                        : undefined
                    }
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${item.start}px)`,
                    }}
                  >
                    <EntryBlock block={block} />
                    {diffsByAnchor.get(block.id)?.map((d, i) => (
                      <DiffCard
                        key={`${i}-${d.path}`}
                        path={d.path}
                        before={d.before}
                        after={d.after}
                      />
                    ))}
                  </div>
                )
              })}
            </div>
          )}
          {trailingDiffs.map((d, i) => (
            <DiffCard key={`${i}-${d.path}`} path={d.path} before={d.before} after={d.after} />
          ))}
          {state.prints.map((p) => (
            <div key={p.id} className="entry print-card card">
              <span className="block-role">printed</span>
              <MarkdownBlock text={p.markdown} />
            </div>
          ))}
          {state.live && (
            <LiveStreamBlock
              live={state.live}
              activity={state.snapshot.activity}
              // an open dialog gates the live tail: queued calls wait behind it
              dialogOpen={(state.snapshot.interactions?.length ?? 0) > 0}
            />
          )}
        </div>
      </div>
      {stick.stuck ? null : (
        <button type="button" className="jump-latest" onClick={stick.jumpToLatest}>
          {stick.unread ? '↓ New output' : '↓ latest'}
        </button>
      )}
      <FindSurface find={find} />
    </div>
  )
}

// useHiddenToolIds keys the hidden-call set on membership rather than array
// identity: the applier replaces live.tools on every streamed tool event, but
// output, progress and verdict deltas never open or retire a call. Holding one
// Set per membership keeps those deltas from re-deriving committed blocks and
// re-rendering their memoized rows.
function useHiddenToolIds(live: AppliedSessionState['live']): ReadonlySet<string> {
  const ids = live?.tools.map((t) => t.id) ?? []
  return useStableValue<ReadonlySet<string>>(new Set(ids), (set, next) => sameMembers(set, next))
}

// useVerdictChips keys the chip map on the pairs committed rendering can read:
// a hidden call never paints its chip, and a verdict attaches while its call is
// still hidden, so the attach itself joins nothing. The map rebuilds exactly
// when a verdict turns readable, the same change that re-derives blocks.
function useVerdictChips(
  verdicts: AppliedSessionState['permitVerdicts'],
  hidden: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  const next = new Map<string, string>()
  for (const v of verdicts) {
    if (!hidden.has(v.id)) next.set(v.id, v.text)
  }
  return useStableValue<ReadonlyMap<string, string>>(next, (map, next) => sameEntries(map, next))
}

// sameMembers fences the set rebuild: equal size plus every id present means
// the same membership even when the source array identity moved.
function sameMembers(set: ReadonlySet<string>, next: ReadonlySet<string>): boolean {
  if (set.size !== next.size) return false
  for (const id of next) {
    if (!set.has(id)) return false
  }
  return true
}

function sameEntries(map: ReadonlyMap<string, string>, next: ReadonlyMap<string, string>): boolean {
  if (map.size !== next.size) return false
  for (const [id, text] of next) {
    if (map.get(id) !== text) return false
  }
  return true
}
