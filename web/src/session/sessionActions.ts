import { childEnded } from '../api/types'
import { useSwarm } from '../providers/swarm'
import { useDrafts } from '../providers/workspace'
import { useLayoutProfile } from '../state/layoutProfile'

// SessionActionItem is one session verb a surface renders its own way; the
// label is the short form menus show, longLabel the sentence-style variant
// the settings modal uses.
interface SessionActionItem {
  id: string
  label: string
  longLabel?: string
  run: () => void
}

interface SessionActionSet {
  ended: boolean
  oneshot: boolean
  pinned: boolean
  pin: SessionActionItem
  // both chain entries stand down once the session ends or steers a one-shot:
  // nothing runs to hand off from
  chainNew?: SessionActionItem
  chainAfter?: SessionActionItem
  group: SessionActionItem
  rename?: SessionActionItem
}

// useSessionActions is the one gating rule for a session's verbs: pin and
// group always, the chain entries only for a live steerable session, rename
// and the chain-after picker only when the host can present them. Every
// consumer renders from this set, so no surface can re-derive the gates.
// `steering` overrides the listing's one-shot read: a mounted session's
// snapshot knows the shape before its roster row does.
export function useSessionActions(
  sessionId: string,
  opts: { steering?: boolean; onChainAfter?: () => void; onRename?: () => void } = {},
): SessionActionSet {
  const { sessions } = useSwarm()
  const { profile, togglePinnedSession } = useLayoutProfile()
  const pinnedSessionIds = profile.focused.pinnedSessionIds
  const { setQueueDraft, setGroupDraft } = useDrafts()
  // the listing is the state of record, a session missing from it reads live
  // until proven otherwise
  const ended = childEnded(sessions.find((s) => s.sessionId === sessionId)?.state ?? '')
  const oneshot = opts.steering ?? sessions.find((s) => s.sessionId === sessionId)?.oneshot === true
  const pinned = pinnedSessionIds.includes(sessionId)

  const chainable = !ended && !oneshot
  return {
    ended,
    oneshot,
    pinned,
    pin: {
      id: 'pin',
      label: pinned ? 'Unpin' : 'Pin',
      run: () => togglePinnedSession(sessionId),
    },
    chainNew: chainable
      ? {
          id: 'chain-new',
          label: 'Chain new session…',
          run: () => setQueueDraft({ parentId: sessionId }),
        }
      : undefined,
    chainAfter:
      chainable && opts.onChainAfter !== undefined
        ? {
            id: 'chain-after',
            label: 'Chain after…',
            longLabel: 'Chain after this session…',
            run: opts.onChainAfter,
          }
        : undefined,
    group: {
      id: 'group',
      // grouping works for ended rows too, the listing still folds their
      // group facts; an ungrouped session lands on the picker
      label: 'Group…',
      run: () => setGroupDraft({ sessionId }),
    },
    rename:
      opts.onRename !== undefined
        ? { id: 'rename', label: 'Rename…', run: opts.onRename }
        : undefined,
  }
}
