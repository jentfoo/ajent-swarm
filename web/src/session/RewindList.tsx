import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'

import { describeError } from '../api/errors'
import { sessions as sessionAPI } from '../api/endpoints'
import type { RewindCandidate } from '../api/types'
import { useInFlight } from '../hooks/primitives/useInFlight'
import { useLatest } from '../hooks/primitives/useLatest'
import { absoluteTime, relativeTime } from '../lib/format'
import { kindClass, kindLabel } from './rewind'
import { useGlobalKey } from '../ui/useGlobalKey'
import { useToastFn } from '../ui/toastContext'

// RewindList is the one rewind picker body behind both chromes: the desktop
// dialog's modal and the phone's bottom sheet. Candidates load per mount,
// every kind lists in the server's tree order with no cap, and one pick
// rewinds, toasts success, prefills a prompt for an edit (warning first when
// its text arrived truncated) and closes. At most one rewind is on the wire;
// repeats inside one commit window stand down. Rows are real buttons, so
// Tab reaches them and Enter or Space activates natively without ever
// double-firing the cursor pick. `keyboard` runs the desktop cursor:
// arrows or j/k move it with DOM focus riding along, sheets stay
// touch-driven but their rows remain focusable controls.
export function RewindList({
  sessionId,
  keyboard = false,
  onClose,
  onPrefill,
}: {
  sessionId: string
  keyboard?: boolean
  onClose: () => void
  onPrefill: (text: string) => void
}): ReactElement {
  const onToast = useToastFn()
  const [candidates, setCandidates] = useState<RewindCandidate[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [busyId, setBusyId] = useState('')
  // pick guard: a repeat lands before busyId commits
  const flight = useInFlight()
  const [cursorId, setCursorId] = useState('')
  const listRef = useRef<HTMLDivElement>(null)

  // one load per mount: a reopen refetches instead of showing stale forks
  useEffect(() => {
    let alive = true
    sessionAPI
      .candidates(sessionId)
      .then((res) => {
        if (alive) setCandidates(res.candidates)
      })
      .catch((err: unknown) => {
        if (!alive) return
        setLoadError(describeError(err, 'Loading rewind points failed.'))
      })
    return () => {
      alive = false
    }
  }, [sessionId])

  // every listed row rewinds somewhere except the head, which only marks where
  // the session stands now
  const rows = candidates ?? []
  const pickable = rows.filter((c) => !c.isHead)
  const at = pickable.findIndex((c) => c.id === cursorId)
  // the cursor opens beside the head: the nearest active point on its branch,
  // never an inactive fork that merely lists last
  const cursorIndex = at >= 0 ? at : pickable.findLastIndex((c) => c.active)
  const cursor = pickable[cursorIndex]?.id ?? ''

  const pick = async (c: RewindCandidate) => {
    if (c.isHead || !flight.enter()) return
    setBusyId(c.id)
    try {
      await sessionAPI.rewind(sessionId, c.id)
      onToast(`Rewound onto ${kindLabel(c.kind)}.`, 'info')
      const text = c.text ?? ''
      if (text !== '') {
        // the truncation warning lands before the prefill it explains
        if (c.truncated) onToast('The prompt was too large to prefill in full.', 'error')
        onPrefill(text) // a rewound prompt opens for editing
      }
      onClose()
    } catch (err) {
      onToast(describeError(err, 'Rewind refused.'), 'error')
    } finally {
      flight.leave()
      setBusyId('')
    }
  }

  // the list's keys read the live cursor through the latest-options mirror,
  // one window binding for the picker's lifetime
  const keysRef = useLatest({ pickable, cursorIndex, pick })
  useGlobalKey({
    enabled: keyboard,
    // the picker lives inside its own modal shell, whose layer must not
    // silence the list's own keys
    ignoreOverlays: true,
    ignoreEditable: true,
    match: (ev) => ['ArrowDown', 'ArrowUp', 'j', 'k', 'Enter'].includes(ev.key),
    claim: false,
    onFire: (ev) => {
      const { pickable: rows, cursorIndex: at, pick: pickRow } = keysRef.current
      const move = (index: number) => {
        const id = rows[Math.max(0, Math.min(index, rows.length - 1))]?.id ?? ''
        setCursorId(id)
        // arrows move DOM focus with the cursor, so Enter and Space activate
        // through the row's own native behavior
        if (id !== '') {
          listRef.current?.querySelector<HTMLElement>(`[data-testid="rewind-${id}"]`)?.focus()
        }
      }
      if (ev.key === 'ArrowDown' || ev.key === 'j') {
        ev.preventDefault()
        move(at + 1)
      } else if (ev.key === 'ArrowUp' || ev.key === 'k') {
        ev.preventDefault()
        move(at - 1)
      } else if (ev.key === 'Enter') {
        // a focused control answers its own Enter -- rows natively, the footer
        // button closes -- so one press never rewinds twice
        const owns =
          ev.target instanceof HTMLElement &&
          ['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes(ev.target.tagName)
        const row = rows[at]
        if (!owns && row !== undefined) {
          ev.preventDefault()
          void pickRow(row)
        }
      }
    },
  })

  // keep the keyboard cursor visible while it moves, like the focus rail
  useEffect(() => {
    if (!keyboard) return
    listRef.current
      ?.querySelector<HTMLElement>('[data-cursor="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [cursor, keyboard])

  return (
    <div className="rewind-list" ref={listRef}>
      {candidates === null && !loadError && (
        <p className="muted" role="status" aria-busy="true">
          Loading rewind points…
        </p>
      )}
      {loadError && <p className="error-text">{loadError}</p>}
      {candidates !== null && rows.length === 0 && !loadError && (
        <p className="muted">Nothing rewirable yet: no prompts, replies or compactions.</p>
      )}
      {rows.map((c) => (
        <button
          key={c.id}
          type="button"
          aria-disabled={c.isHead || busyId !== '' || undefined}
          data-cursor={keyboard && c.id === cursor ? true : undefined}
          data-testid={`rewind-${c.id}`}
          className={`rewind-row ${c.isHead ? 'head' : ''} ${c.active ? '' : 'off'}`}
          title={`${kindLabel(c.kind)} · ${c.isHead ? 'current head' : absoluteTime(c.ts)}`}
          onClick={() => void pick(c)}
          onFocus={keyboard ? () => setCursorId(c.id) : undefined}
        >
          <span className="rewind-guide" aria-hidden="true">
            {c.guide ?? ''}
          </span>
          <span className={`rewind-tag ${kindClass(c.kind)}`}>{kindLabel(c.kind)}</span>
          <span className={`rewind-dot ${kindClass(c.kind)}`} aria-hidden="true" />
          <span className="rewind-label">{c.label || c.id}</span>
          <span className="rewind-detail">
            {c.isHead ? 'current' : relativeTime(c.ts)}
            {c.truncated ? ' · truncated' : ''}
          </span>
        </button>
      ))}
    </div>
  )
}
