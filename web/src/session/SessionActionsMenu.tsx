import { useState } from 'react'
import type { ReactElement } from 'react'

import { HamburgerDialog } from '../ui/HamburgerDialog'
import { ChainTargets } from './ChainTargets'
import { useDrafts } from '../providers/workspace'
import { SettingsMenu } from './SettingsMenu'
import { useSessionActions } from './sessionActions'

// SessionActionsMenu is the settings affordance a session's own chrome
// carries: the shared settings.get/settings.set menu over that session's
// control socket, plus the keyboard routes into chaining and grouping. "Chain
// new session" lands a fresh-session draft with this session as the parent,
// "Chain after this session" swaps the modal into a target picker, picking
// one hands the draft to the shared chain dialog with this session as the
// parent. Both entries stand down once the session ends: nothing runs to
// hand off from. "Group…" opens the shared group editor, grouped or not, and
// stays for an ended session. It lives in the chat header and on session
// cards, so a session is always the context for its agent settings, never a
// picker elsewhere.
export function SessionActionsMenu({ sessionId }: { sessionId: string }): ReactElement {
  const { setChainDraft } = useDrafts()
  const [picking, setPicking] = useState(false)
  const actions = useSessionActions(sessionId, { onChainAfter: () => setPicking(true) })

  return (
    <HamburgerDialog label="Agent settings" title="Agent settings for this session">
      {picking ? (
        <>
          <p className="muted">Pick the session that runs after this one:</p>
          <ChainTargets
            parentId={sessionId}
            onPick={(childId) => {
              setPicking(false)
              setChainDraft({ parentId: sessionId, childId })
            }}
          />
        </>
      ) : (
        <>
          <SettingsMenu sessionId={sessionId} />
          {/* chain entries stand down once the session ends, nothing runs to
              hand off from; grouping works for ended rows too, so its entry
              stays, and an ungrouped session lands on the picker */}
          <div className="settings-chain-entry">
            {actions.chainNew && (
              <button type="button" onClick={actions.chainNew.run}>
                {actions.chainNew.label}
              </button>
            )}
            {actions.chainAfter && (
              <button type="button" onClick={actions.chainAfter.run}>
                {actions.chainAfter.longLabel}
              </button>
            )}
            <button type="button" onClick={actions.group.run}>
              {actions.group.label}
            </button>
          </div>
        </>
      )}
    </HamburgerDialog>
  )
}
