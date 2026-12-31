import { useCallback, useEffect, useId, useState } from 'react'
import type { ReactElement } from 'react'

import { describeError } from '../api/errors'
import { sessions as sessionAPI } from '../api/endpoints'
import type { ModelState, SettingRow } from '../api/types'
import { ModelSelectOptions } from '../ui/ModelSelectOptions'

// hiddenSettingKeys are rows other chat chrome owns: tools live behind the
// /tools buttons and mode lives in the header dropdown, so neither repeats as
// a settings row on desktop or mobile.
const hiddenSettingKeys = new Set(['tools.enabled', 'permissions.mode'])

// modelSettingKey is upstream's model row, its value must name a registry
// entry, so it edits as a selection instead of free text.
const modelSettingKey = 'model'

// roleModelSettingKeys are ajent's role model rows: the model sub-agent
// children run on and the model judging gated calls under auto. Keep in step
// with ajent's pkg/command settingSpecs.
const roleModelSettingKeys = new Set(['subagent.model', 'permissions.classifierModel'])

// classifierSettingKey is the role row the newer ajent lists beside
// subagent.model. Its presence proves this session's ajent takes "" and null
// on a role row, so the inherit entry and the reset unlock, an older build
// refuses both.
const classifierSettingKey = 'permissions.classifierModel'

// SettingsMenu is the shared settings.get/settings.set menu: rows grouped in
// ajent's /settings order, one call per change with persist left off so edits
// stay session-only by default. Both the mobile full-screen route and phase
// 14's desktop hamburger render this component. Model-backed rows (the
// session model and the two role models) select from this session's own
// registry, fetched once per menu.
export function SettingsMenu({ sessionId }: { sessionId: string }): ReactElement {
  const [rows, setRows] = useState<SettingRow[]>([])
  const [registry, setRegistry] = useState<ModelState[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let alive = true
    sessionAPI
      .settings(sessionId)
      .then((res) => {
        if (!alive) return
        setRows(res.rows ?? [])
        setError('')
      })
      .catch((err: unknown) => alive && setError(describeError(err, 'Reading settings failed.')))
      .finally(() => alive && setLoading(false))
    // the registry backs every model-backed row, a failed listing leaves
    // each of them on its current value
    sessionAPI
      .models(sessionId)
      .then((res) => alive && setRegistry(res.models ?? []))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [sessionId])

  // the newer role semantics unlock on the row the newer ajent lists
  const inheritSupported = rows.some((row) => row.key === classifierSettingKey)

  const apply = useCallback(
    async (row: SettingRow, value: unknown) => {
      try {
        const res = await sessionAPI.setSetting(sessionId, row.key ?? '', value)
        setRows((prev) => prev.map((r) => (r.key === row.key ? res.row : r)))
      } catch (err) {
        setError(describeError(err, 'Change refused.'))
      }
    },
    [sessionId],
  )

  return (
    <div className="settings-menu" aria-label="Agent settings">
      {loading && (
        <p className="muted" role="status" aria-busy="true">
          Reading settings…
        </p>
      )}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      {!loading &&
        rows
          .filter((row) => !hiddenSettingKeys.has(row.key ?? ''))
          .map((row) => (
            <SettingEditor
              // the value and source ride the key so an applied change remounts
              // the editor with a fresh draft instead of syncing state in an
              // effect
              key={`${row.key ?? row.label}:${stringify(row.value)}:${row.source ?? ''}`}
              row={row}
              registry={registry}
              inheritSupported={inheritSupported}
              onApply={apply}
            />
          ))}
    </div>
  )
}

// SettingEditor renders one row by its value's shape: booleans toggle in
// place, the model rows pick from the session's own registry, everything else
// edits as text with an Apply button. Uneditable rows render their reason
// instead of a control. Every editable control takes its name from the
// visible label through aria-labelledby.
function SettingEditor({
  row,
  registry,
  inheritSupported,
  onApply,
}: {
  row: SettingRow
  registry: ModelState[]
  inheritSupported: boolean
  onApply: (row: SettingRow, value: unknown) => Promise<void>
}): ReactElement {
  const [draft, setDraft] = useState(() => stringify(row.value))
  const labelId = useId()

  if (!row.editable) {
    return (
      <div className="setting-row disabled" data-setting-key={row.key}>
        <span className="setting-label">{row.label}</span>
        <span className="muted setting-value">
          {stringify(row.value)}
          {row.reason ? ` · ${row.reason}` : ''}
        </span>
      </div>
    )
  }

  if (typeof row.value === 'boolean') {
    return (
      <div className="setting-row" data-setting-key={row.key}>
        <span className="setting-label" id={labelId}>
          {row.label}
        </span>
        <button
          type="button"
          onClick={() => void onApply(row, !row.value)}
          aria-pressed={row.value}
          aria-labelledby={labelId}
        >
          {row.value ? 'on' : 'off'}
        </button>
      </div>
    )
  }

  if (row.key === modelSettingKey) {
    return <ModelSettingRow row={row} registry={registry} labelId={labelId} onApply={onApply} />
  }

  if (row.key !== undefined && roleModelSettingKeys.has(row.key)) {
    return (
      <RoleModelSettingRow
        row={row}
        registry={registry}
        inheritSupported={inheritSupported}
        labelId={labelId}
        onApply={onApply}
      />
    )
  }

  return (
    <form
      className="setting-row text"
      data-setting-key={row.key}
      onSubmit={(ev) => {
        ev.preventDefault()
        void onApply(row, parseValue(draft))
      }}
    >
      <span className="setting-label" id={labelId}>
        {row.label}
      </span>
      <input value={draft} aria-labelledby={labelId} onChange={(ev) => setDraft(ev.target.value)} />
      {draft !== stringify(row.value) && <button type="submit">Apply</button>}
    </form>
  )
}

// ModelSettingRow lists this session's registry for the session model row and
// applies the chosen key through the same settings.set path as every other
// row. Options render through the shared ModelSelectOptions, the same tiered
// layout every model select and the chat model button use.
function ModelSettingRow({
  row,
  registry,
  labelId,
  onApply,
}: {
  row: SettingRow
  registry: ModelState[]
  labelId: string
  onApply: (row: SettingRow, value: unknown) => Promise<void>
}): ReactElement {
  const current = stringify(row.value)
  return (
    <div className="setting-row text" data-setting-key={row.key}>
      <span className="setting-label" id={labelId}>
        {row.label}
      </span>
      <select
        value={current}
        aria-labelledby={labelId}
        onChange={(ev) => void onApply(row, ev.target.value)}
      >
        {current !== '' && !registry.some((m) => m.key === current) && (
          <option value={current}>{current}</option>
        )}
        <ModelSelectOptions models={registry} />
      </select>
    </div>
  )
}

// RoleModelSettingRow edits a role model row as a selection: this session's
// registry beside "Session model", which pins the role to whatever model the
// session runs (ajent's "" on the row). A session override, a key or the pin
// itself, offers Reset, which drops the override so the config layers apply
// again (ajent's null). A key the registry no longer lists stays visible
// flagged as missing: ajent itself warns and falls back to the session model
// rather than failing. The change reaches the role at its next use, the next
// sub-agent spawn or gated call.
function RoleModelSettingRow({
  row,
  registry,
  inheritSupported,
  labelId,
  onApply,
}: {
  row: SettingRow
  registry: ModelState[]
  inheritSupported: boolean
  labelId: string
  onApply: (row: SettingRow, value: unknown) => Promise<void>
}): ReactElement {
  const current = roleModelKey(row.value)
  const missing = current !== '' && registry.length > 0 && !registry.some((m) => m.key === current)
  const override = row.source === 'session'

  return (
    <div className="setting-row text" data-setting-key={row.key}>
      <span className="setting-label" id={labelId}>
        {row.label}
      </span>
      <select
        value={current}
        aria-labelledby={labelId}
        onChange={(ev) => void onApply(row, ev.target.value)}
      >
        {/* an older ajent refuses "" on a role row, so its inherit entry shows
            the current state but cannot be picked */}
        <option value="" disabled={!inheritSupported}>
          Session model
        </option>
        {current !== '' && missing && <option value={current}>{current} (missing)</option>}
        <ModelSelectOptions models={registry} />
      </select>
      {override && inheritSupported && (
        <button
          type="button"
          title="Drop this session's override so the configured models apply"
          onClick={() => void onApply(row, null)}
        >
          Reset
        </button>
      )}
    </div>
  )
}

// roleModelKey reads a role row's value: ajent's "default" keyword and an
// absent value both mean the session model.
function roleModelKey(value: unknown): string {
  if (typeof value !== 'string' || value === 'default') return ''
  return value
}

// stringify renders one wire JSON value for editing, parseValue reads the
// editor's text back in the row's own shape.
function stringify(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  return JSON.stringify(value)
}

function parseValue(text: string): unknown {
  const trimmed = text.trim()
  if (trimmed === '') return ''
  try {
    return JSON.parse(trimmed)
  } catch {
    return text // a plain string the row's own validation will judge
  }
}
