import { describe, expect, it } from 'vitest'

import {
  defaultDraft,
  draftFromJob,
  draftsEqual,
  duplicateDraft,
  localInputToDate,
  maxNameLen,
  maxSessionNameLen,
  maxToolsLen,
  maxTriggerLen,
  scheduleValid,
  toPayload,
  validateDraft,
  validDailyTime,
  validSessionName,
} from './jobDraft'
import type { Job } from '../api/types'

const stored: Job = {
  id: 7,
  name: 'nightly',
  workspace: '/repo',
  commandPrefix: '',
  prompt: 'sweep the logs',
  spawnMode: 'new',
  enabled: true,
  scheduleKind: 'daily',
  dailyTime: '09:00',
  tz: 'UTC',
  nextRunAt: '2026-11-07T09:00:00Z',
  onMissed: 'skip',
  overlap: 'run',
  timeoutMinutes: 0,
  keepAlive: false,
  createdAt: '2026-11-01T00:00:00Z',
}

describe('validateDraft', () => {
  it('accepts a filled draft', () => {
    const draft = { ...defaultDraft(), name: 'job', workspace: '/repo' }
    expect(validateDraft(draft)).toEqual({})
  })

  it('skips the schedule rules the server owns for queued drafts', () => {
    // a queued row without a slot saves fine: the server pins the schedule
    // and resolves the slot itself
    const draft = { ...defaultDraft(), name: 'j', workspace: '/w', onceAt: '' }
    expect(validateDraft({ ...draft, scheduleKind: 'once' })).toHaveProperty('onceAt')
    expect(validateDraft({ ...draft, scheduleKind: 'once' }, true)).toEqual({})
    expect(validateDraft({ ...draft, scheduleKind: 'daily', dailyTime: '9:' }, true)).toEqual({})
  })

  it('still checks the fields a queued edit owns', () => {
    const draft = { ...defaultDraft(), name: '   ', timeoutMinutes: -1 }
    const errors = validateDraft(draft, true)
    expect(errors.name).toBeDefined()
    expect(errors.timeoutMinutes).toBeDefined()
  })

  it('mirrors the backend field rules per field', () => {
    const cases: Array<{
      name: string
      mutate: (d: ReturnType<typeof defaultDraft>) => void
      field: string
    }> = [
      { name: 'empty_name', mutate: (d) => void (d.name = '   '), field: 'name' },
      { name: 'long_name', mutate: (d) => void (d.name = 'x'.repeat(201)), field: 'name' },
      { name: 'missing_workspace', mutate: (d) => void (d.workspace = ''), field: 'workspace' },
      {
        name: 'resume_needs_target',
        mutate: (d) => void ((d.spawnMode = 'resume'), (d.sessionTarget = '')),
        field: 'sessionTarget',
      },
      {
        name: 'session_rejects_bad_name',
        mutate: (d) => void ((d.spawnMode = 'session'), (d.sessionTarget = '-nope')),
        field: 'sessionTarget',
      },
      {
        name: 'session_target_too_long',
        mutate: (d) => void ((d.spawnMode = 'session'), (d.sessionTarget = 'x'.repeat(65))),
        field: 'sessionTarget',
      },
      {
        name: 'once_needs_slot',
        mutate: (d) => void ((d.scheduleKind = 'once'), (d.onceAt = '')),
        field: 'onceAt',
      },
      {
        name: 'interval_must_be_positive',
        mutate: (d) => void ((d.intervalValue = 0), (d.intervalUnit = 'minutes')),
        field: 'interval',
      },
      {
        name: 'interval_too_large',
        mutate: (d) => void ((d.intervalValue = 400), (d.intervalUnit = 'days')),
        field: 'interval',
      },
      {
        name: 'bad_daily_time',
        mutate: (d) => void ((d.scheduleKind = 'daily'), (d.dailyTime = '25:00')),
        field: 'dailyTime',
      },
      {
        name: 'negative_timeout',
        mutate: (d) => void (d.timeoutMinutes = -1),
        field: 'timeoutMinutes',
      },
    ]
    for (const tt of cases) {
      const draft = defaultDraft()
      tt.mutate(draft)
      expect(Object.keys(validateDraft(draft))).toContain(tt.field)
    }
  })

  it('rejects a non-finite timeout', () => {
    const draft = { ...defaultDraft(), name: 'j', workspace: '/w' }
    // non-finite reads must fail validation, not coerce to an unlimited save
    expect(validateDraft({ ...draft, timeoutMinutes: Number.NaN })).toHaveProperty('timeoutMinutes')
    expect(validateDraft({ ...draft, timeoutMinutes: Infinity })).toHaveProperty('timeoutMinutes')
  })

  it('splits the session target bound from the job name bound', () => {
    // one draft holding both edges: a 200-character job name passes while a
    // 65-character session target fails ajent's tighter cap
    const overTarget = {
      ...defaultDraft(),
      name: 'x'.repeat(maxNameLen),
      workspace: '/repo',
      spawnMode: 'session' as const,
      sessionTarget: 'y'.repeat(maxSessionNameLen + 1),
    }
    expect(validateDraft(overTarget)).toEqual({ sessionTarget: expect.any(String) })

    const fits = { ...overTarget, sessionTarget: 'y'.repeat(maxSessionNameLen) }
    expect(validateDraft(fits)).toEqual({})
  })

  it('counts name length in bytes like the server', () => {
    // 199 ASCII plus one emoji passes the UTF-16 count but exceeds 200 bytes
    const passesUtf16 = {
      ...defaultDraft(),
      workspace: '/repo',
      name: 'x'.repeat(199) + '\u{1F600}',
    }
    expect([...passesUtf16.name].length).toBeLessThanOrEqual(maxNameLen)
    expect(validateDraft(passesUtf16)).toHaveProperty('name')

    const fitsInBytes = { ...defaultDraft(), workspace: '/repo', name: 'x'.repeat(199) + 'y' }
    expect(validateDraft(fitsInBytes)).toEqual({})
  })

  it('counts trigger command length in bytes like the server', () => {
    const emoji = '\u{1F600}' // four UTF-8 bytes per emoji
    const tooBig = {
      ...defaultDraft(),
      workspace: '/repo',
      triggerCommand: emoji.repeat(501),
    }
    expect(validateDraft(tooBig)).toHaveProperty('triggerCommand')

    const fitsInBytes = {
      ...defaultDraft(),
      name: 'job',
      workspace: '/repo',
      triggerCommand: 'x'.repeat(maxTriggerLen),
    }
    expect(validateDraft(fitsInBytes)).toEqual({})
  })

  it('accepts one-digit daily times like the backend', () => {
    expect(validDailyTime('7:05')).toBe(true)
    expect(validDailyTime('09:60')).toBe(false)
    expect(validDailyTime('0900')).toBe(false)
    expect(validDailyTime('9:')).toBe(false)
  })

  it('validates session names by ajent charset', () => {
    expect(validSessionName('fix-auth/2.0_x')).toBe(true)
    expect(validSessionName('-lead')).toBe(false)
    expect(validSessionName('has space')).toBe(false)
    expect(validSessionName('')).toBe(false)
    expect(validSessionName('x'.repeat(maxSessionNameLen))).toBe(true)
    expect(validSessionName('x'.repeat(maxSessionNameLen + 1))).toBe(false)
  })
})

describe('scheduleValid', () => {
  it('gates each kind on its own fields', () => {
    const cases: Array<{
      name: string
      mutate: (d: ReturnType<typeof defaultDraft>) => void
      want: boolean
    }> = [
      // the untouched draft is interval-shaped and valid, proving non-schedule
      // errors like a missing name never gate the predicate
      { name: 'interval_default', mutate: () => {}, want: true },
      { name: 'interval_zero', mutate: (d) => void (d.intervalValue = 0), want: false },
      {
        name: 'interval_oversize',
        mutate: (d) => void ((d.intervalValue = 400), (d.intervalUnit = 'days')),
        want: false,
      },
      { name: 'once_unpicked', mutate: (d) => void (d.scheduleKind = 'once'), want: false },
      {
        name: 'once_picked',
        mutate: (d) => void ((d.scheduleKind = 'once'), (d.onceAt = '2026-11-12T09:00')),
        want: true,
      },
      {
        name: 'daily_half_typed',
        mutate: (d) => void ((d.scheduleKind = 'daily'), (d.dailyTime = '9:')),
        want: false,
      },
    ]
    for (const tt of cases) {
      const draft = defaultDraft()
      tt.mutate(draft)
      expect(scheduleValid(draft)).toBe(tt.want)
    }
  })
})

describe('toPayload', () => {
  it('maps interval drafts onto stored seconds', () => {
    const draft = {
      ...defaultDraft(),
      name: 'j',
      workspace: '/w',
      intervalValue: 2,
      intervalUnit: 'hours' as const,
    }
    expect(toPayload(draft).intervalSeconds).toBe(7200)
  })

  it('converts once slots into ISO timestamps', () => {
    const draft = { ...defaultDraft(), scheduleKind: 'once' as const, onceAt: '2026-11-06T14:00' }
    const payload = toPayload(draft)
    expect(payload.nextRunAt).toBe(new Date('2026-11-06T14:00').toISOString())
  })

  it('echoes a stored once slot through an unrelated edit', () => {
    const draft = draftFromJob({
      ...stored,
      scheduleKind: 'once',
      nextRunAt: '2026-11-07T09:00:30Z',
    })
    const payload = toPayload({ ...draft, name: 'renamed', prompt: 'changed' }, stored.id)
    expect(payload.nextRunAt).toBe('2026-11-07T09:00:30Z')
  })

  it('picks a fresh minute when the picker moves', () => {
    const draft = draftFromJob({
      ...stored,
      scheduleKind: 'once',
      nextRunAt: '2026-11-07T09:00:30Z',
    })
    const payload = toPayload({ ...draft, onceAt: '2026-11-08T10:20' }, stored.id)
    expect(payload.nextRunAt).toBe(new Date('2026-11-08T10:20').toISOString())
  })

  it('sends null when no slot was picked', () => {
    const draft = draftFromJob({ ...stored, scheduleKind: 'once', nextRunAt: null })
    expect(draft.onceAt).toBe('')
    expect(toPayload(draft).nextRunAt).toBeNull()
  })

  it('keeps identity and anchor facts when editing', () => {
    const draft = draftFromJob(stored)
    const payload = toPayload(draft, stored.id)
    expect(payload.id).toBe(7)
    // recurring rows never carry nextRunAt: the server keeps the stored slot
    expect('nextRunAt' in payload).toBe(false)
  })
})

describe('draftFromJob', () => {
  it('round-trips a stored row into editable fields and back', () => {
    const draft = draftFromJob(stored)
    expect(draft.name).toBe('nightly')
    expect(draft.dailyTime).toBe('09:00')
    expect(draft.tz).toBe('UTC')

    const payload = toPayload(draft, stored.id) as Record<string, unknown>
    for (const key of [
      'name',
      'workspace',
      'prompt',
      'scheduleKind',
      'dailyTime',
      'tz',
      'enabled',
    ]) {
      expect(payload[key]).toBe(stored[key as keyof Job])
    }
  })

  it('seeds once slots as local input values', () => {
    const draft = draftFromJob({ ...stored, scheduleKind: 'once' })
    const parsed = localInputToDate(draft.onceAt)
    expect(parsed?.getTime()).toBe(new Date(stored.nextRunAt!).getTime())
  })

  it('seeds the echoed once slot from the row', () => {
    const job: Job = { ...stored, scheduleKind: 'once', nextRunAt: '2026-11-07T09:00:30Z' }
    const draft = draftFromJob(job)
    // the echo keeps the stored seconds the minute-precision picker cannot show
    expect(draft.onceSlotISO).toBe('2026-11-07T09:00:30Z')
    const parsed = localInputToDate(draft.onceAt)
    expect(parsed?.getTime()).toBe(Math.floor(Date.parse(job.nextRunAt!) / 60000) * 60000)
  })

  it('keeps sub-minute intervals through an edit round trip', () => {
    const draft = draftFromJob({ ...stored, scheduleKind: 'interval', intervalSeconds: 30 })
    expect(draft.intervalValue).toBe(30)
    expect(draft.intervalUnit).toBe('seconds')
    expect(toPayload(draft, stored.id).intervalSeconds).toBe(30)
  })
})

describe('duplicateDraft', () => {
  it('copies a row verbatim with the seeded adjustments', () => {
    const draft = duplicateDraft(stored)
    expect(draft).toEqual({ ...draftFromJob(stored), name: 'Copy of nightly', enabled: false })
    // the copy opens ready to save under the client's own validation
    expect(validateDraft(draft)).toEqual({})
  })

  it('clips the copied name to the server byte bound', () => {
    const emoji = '\u{1F600}' // four UTF-8 bytes per emoji
    const draft = duplicateDraft({ ...stored, name: emoji.repeat(80) })
    expect(validateDraft(draft)).toEqual({})
    // 'Copy of ' spends 8 of the 200 bytes, the rest fills with whole emojis
    expect([...draft.name]).toHaveLength(8 + 48)

    const ascii = duplicateDraft({ ...stored, name: 'y'.repeat(300) })
    expect([...ascii.name]).toHaveLength(maxNameLen)
  })

  it('clears a one shot slot but keeps recurring fields', () => {
    const once = duplicateDraft({ ...stored, scheduleKind: 'once' })
    expect(once.onceAt).toBe('')
    expect(once.onceSlotISO).toBe('') // no stored slot left to echo

    const daily = duplicateDraft(stored)
    expect(daily.onceAt).not.toBe('') // the stored next slot still round-trips
    expect(daily.dailyTime).toBe('09:00')
  })
})

describe('tool selection', () => {
  it('round-trips a custom list through draft and payload', () => {
    const job = { ...stored, toolsCustom: true, tools: 'builtin:read,builtin:web_search' }
    const draft = draftFromJob(job)
    expect(draft.customTools).toBe(true)
    expect(draft.tools).toEqual(['builtin:read', 'builtin:web_search'])

    const payload = toPayload(draft, job.id)
    expect(payload.toolsCustom).toBe(true)
    expect(payload.tools).toBe('builtin:read,builtin:web_search')
  })

  it('drops junk from a hand-edited stored list', () => {
    const draft = draftFromJob({
      ...stored,
      toolsCustom: true,
      tools: ' builtin:read ,,builtin:read,',
    })
    expect(draft.tools).toEqual(['builtin:read'])
  })

  it('clears the payload tools when custom is off', () => {
    const draft = { ...defaultDraft(), name: 'j', workspace: '/w' }
    const payload = toPayload({ ...draft, tools: ['builtin:read'] })
    expect(payload.toolsCustom).toBe(false)
    expect(payload.tools).toBe('') // the server stores no list without the flag
  })

  it('keeps a custom set through duplication', () => {
    const job = { ...stored, toolsCustom: true, tools: 'builtin:read' }
    const draft = duplicateDraft(job)
    expect(draft.customTools).toBe(true)
    expect(draft.tools).toEqual(['builtin:read'])
  })

  it('bounds the joined list like the server does', () => {
    const draft = {
      ...defaultDraft(),
      name: 'j',
      workspace: '/w',
      customTools: true,
      tools: ['x'.repeat(maxToolsLen + 1)],
    }
    expect(validateDraft(draft)).toHaveProperty('tools')

    const fits = { ...draft, tools: ['builtin:read'] }
    expect(validateDraft(fits)).toEqual({})
  })

  it('ignores the list bound while custom is off', () => {
    const draft = {
      ...defaultDraft(),
      name: 'j',
      workspace: '/w',
      customTools: false,
      tools: ['x'.repeat(maxToolsLen + 1)],
    }
    expect(validateDraft(draft)).toEqual({})
  })
})

describe('trigger fields', () => {
  it('round-trips weekdays through the payload in canonical order', () => {
    const draft = { ...defaultDraft(), weekdays: ['fri', 'mon'] as const }
    const payload = toPayload(draft as never)
    expect(payload.weekdays).toBe('mon,fri')
    // once jobs never carry a weekday restriction
    const once = toPayload({ ...draft, scheduleKind: 'once' } as never)
    expect(once.weekdays).toBeUndefined()
  })

  it('parses stored weekdays and ignores unknown tokens', () => {
    const job = { ...stored, weekdays: 'wed,sat,bogus' }
    const draft = draftFromJob(job)
    expect(draft.weekdays).toEqual(['wed', 'sat'])
  })

  it('carries the trigger command fields into the payload', () => {
    const draft = {
      ...defaultDraft(),
      triggerCommand: ' git pull ',
      triggerOn: 'error' as const,
      runWhenIdle: true,
      idleMaxDelaySeconds: -5,
    }
    const payload = toPayload(draft)
    expect(payload.triggerCommand).toBe(' git pull ') // trimmed server-side
    expect(payload.triggerOn).toBe('error')
    expect(payload.runWhenIdle).toBe(true)
    expect(payload.idleMaxDelaySeconds).toBe(0) // negative clamps to wait forever
  })

  it('flags an oversized trigger command', () => {
    const draft = { ...defaultDraft(), triggerCommand: 'x'.repeat(2001) }
    expect(validateDraft(draft)).toHaveProperty('triggerCommand')
  })
})

// Draft is a stand-in shape with the field kinds the comparison must handle:
// scalars, booleans and picked lists.
interface Draft {
  name: string
  count: number
  keep: boolean
  weekdays: string[]
  tools: string[]
}

function draft(): Draft {
  return { name: 'job', count: 30, keep: false, weekdays: [], tools: [] }
}

describe('draftsEqual', () => {
  it('matches untouched drafts against their sources', () => {
    expect(draftsEqual(draft(), draft())).toBe(true)
  })

  it('flags any edited field', () => {
    const cases: Array<{ name: string; edit: (d: Draft) => void }> = [
      { name: 'text_field', edit: (d) => void (d.name = 'changed') },
      { name: 'number_field', edit: (d) => void (d.count = 5) },
      { name: 'boolean_field', edit: (d) => void (d.keep = true) },
      { name: 'picked_list', edit: (d) => d.weekdays.push('mon') },
    ]
    for (const tt of cases) {
      const edited = draft()
      tt.edit(edited)
      expect(draftsEqual(edited, draft())).toBe(false)
    }
  })

  it('flags removing every pick', () => {
    const source = { ...draft(), weekdays: ['mon', 'wed'], tools: ['builtin:read'] }
    // dropping the last pick must read as dirty, not vacuously equal
    expect(draftsEqual({ ...source, weekdays: [] }, source)).toBe(false)
    expect(draftsEqual(source, { ...source, weekdays: [] })).toBe(false)
    expect(draftsEqual({ ...source, tools: [] }, source)).toBe(false)
    expect(draftsEqual(source, { ...source, tools: [] })).toBe(false)
    // shrinking short of empty differs too
    expect(draftsEqual({ ...source, weekdays: ['mon'] }, source)).toBe(false)
  })

  it('reads reordered picks as the same choice', () => {
    const picked = { ...draft(), weekdays: ['tue', 'thu'], tools: ['a', 'b'] }
    // the pickers rebuild their arrays by filter and append, so untoggle plus
    // retoggle reorders without changing what would be lost on a close
    const rebuilt = { ...picked, weekdays: ['thu', 'tue'], tools: ['b', 'a'] }
    expect(draftsEqual(picked, rebuilt)).toBe(true)
  })

  it("walks the source side's own keys", () => {
    // the walk keys off the first argument's keys, so the compared side's
    // extra fields cannot slip a difference through
    const widened = { ...draft(), fresh: true } as Draft & { fresh: boolean }
    expect(draftsEqual(widened, draft())).toBe(false)
    expect(draftsEqual(draft(), widened)).toBe(true)
  })
})
