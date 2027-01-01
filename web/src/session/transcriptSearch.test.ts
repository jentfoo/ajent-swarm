import { describe, expect, it } from 'vitest'

import { deriveBlocks } from '../state/derive'
import type { DerivedBlock } from '../state/derive'
import type { DiffView } from '../state/eventApplier'
import { entry, messageEntry } from '../state/testFixtures'
import { buildSearchIndex, matchBlocks, nearestFrom, sameMatch } from './transcriptSearch'

// The find machinery stays pure here, tested apart from DOM virtualization.

// idx anchors diffs under their block the way the view's memo does.
function idx(blocks: readonly DerivedBlock[], diffs: readonly DiffView[] = []) {
  const anchored = new Map<string, DiffView[]>()
  for (const d of diffs) {
    const list = anchored.get(d.afterId)
    if (list === undefined) anchored.set(d.afterId, [d])
    else list.push(d)
  }
  return buildSearchIndex(blocks, anchored)
}

const textsOf = (blocks: readonly DerivedBlock[]) =>
  idx(blocks).flatMap((b) => b.regions.map((r) => r.text))

describe('search extraction', () => {
  it('extracts the visible text of every block kind', () => {
    const blocks: DerivedBlock[] = [
      { kind: 'user', id: 'u1', text: 'fix the bug', images: [] },
      { kind: 'chained', id: 'c1', body: 'parent tail', truncated: false, prompt: 'child prompt' },
      {
        kind: 'injected',
        id: 'i1',
        replayed: true,
        shellRun: false,
        label: 'Plan',
        body: 'step one',
      },
      {
        kind: 'assistant',
        id: 'a1',
        thinking: ['private musing'],
        parts: [
          { kind: 'text', text: 'all done' },
          {
            kind: 'call',
            call: { id: 'call_1', name: 'Bash', outputs: [], input: { cmd: 'go test' } },
          },
        ],
      },
      {
        kind: 'tool-results',
        id: 't1',
        results: [{ callId: 'call_1', toolName: 'Bash', text: 'PASS', images: [], isError: false }],
      },
      { kind: 'compaction', id: 'k1' },
      { kind: 'notice', id: 'n1', level: 'warn', text: 'heads up' },
      { kind: 'unknown', id: 'x1', type: 'brand_new' },
    ]
    expect(textsOf(blocks)).toEqual([
      'fix the bug',
      'child prompt',
      'parent tail',
      'Plan\nstep one',
      'private musing',
      'all done',
      'Bash\n{\n  "cmd": "go test"\n}',
      'PASS',
      'context compacted',
      'heads up',
      '[brand_new]',
    ])
    const labels = idx(blocks).flatMap((b) => b.regions.map((r) => r.label))
    expect(labels).toEqual([
      'user',
      'chained prompt',
      'parent response',
      'context',
      'thinking',
      'assistant',
      'tool Bash',
      'tool Bash',
      'compaction',
      'warn notice',
      'unknown',
    ])
  })

  it('extracts edit calls as their painted op texts', () => {
    const blocks: DerivedBlock[] = [
      {
        kind: 'assistant',
        id: 'a1',
        thinking: [],
        parts: [
          {
            kind: 'call',
            call: {
              id: 'call_1',
              outputs: [],
              name: 'edit',
              input: { path: 'main.go', edits: [{ oldText: 'alpha', newText: 'beta' }] },
            },
          },
        ],
      },
    ]
    expect(textsOf(blocks)).toContain('edit\nmain.go\nalpha\nbeta')
  })

  it('malformed edit stays raw', () => {
    // a shape upstream's decoder rejects renders as pretty-printed input, the
    // same fallback the card paints, so search never matches a fabricated diff
    const blocks: DerivedBlock[] = [
      {
        kind: 'assistant',
        id: 'a1',
        thinking: [],
        parts: [
          {
            kind: 'call',
            call: {
              id: 'call_1',
              outputs: [],
              name: 'edit',
              input: {
                path: 'main.go',
                edits: [{ oldText: 'alpha', newText: 'beta', replace_all: 'true' }],
              },
            },
          },
        ],
      },
    ]
    const texts = textsOf(blocks)
    expect(texts).toEqual([expect.stringContaining('"replace_all": "true"')])
    expect(texts[0]).toMatch(/^edit\n\{/) // raw pretty-print, never the op texts
  })

  it('prefers a failed result fault like the card paints', () => {
    const blocks: DerivedBlock[] = [
      {
        kind: 'tool-results',
        id: 't1',
        results: [
          { callId: 'c1', text: 'boom', images: [], isError: true, fault: 'boom: panic here' },
        ],
      },
    ]
    expect(textsOf(blocks)).toEqual(['boom: panic here'])
  })

  it('extracts system labels from the derivation', () => {
    const blocks = deriveBlocks(
      ['01M', '01S'],
      new Map([
        ['01M', entry('01M', undefined, 'model_change', { model: 'gpt' })],
        ['01S', entry('01S', '01M', 'session_name', { name: 'swarm run' })],
      ]),
    )
    expect(textsOf(blocks)).toEqual(['model changed to gpt', 'renamed to swarm run'])
  })

  it('indexes anchored diffs and skips trailing ones', () => {
    const blocks: DerivedBlock[] = [{ kind: 'user', id: 'u1', text: 'prompt', images: [] }]
    const anchored: DiffView = { path: 'a.go', before: 'old', after: 'new', afterId: 'u1' }
    const trailing: DiffView = { path: 'b.go', before: 'x', after: 'y', afterId: '' }
    const index = idx(blocks, [anchored, trailing])
    expect(index).toHaveLength(1)
    expect(index[0].regions.at(-1)).toMatchObject({
      label: 'diff',
      text: 'a.go\n@@ -1 +1 @@\nold\nnew',
    })

    // a diff hit lands on the row the card rides
    expect(matchBlocks(index, 'a.go')[0]).toMatchObject({ blockId: 'u1', label: 'diff' })
    expect(matchBlocks(index, 'b.go')).toEqual([])
  })

  it('indexes only the hunks a diff paints', () => {
    // a one-line rewrite in a 20-line file: context keeps three rows on each
    // side, everything else stays outside the hunks the card renders
    const file = (n: number, at: number, text: string): string =>
      Array.from({ length: n }, (_, i) => (i === at ? text : `l${i + 1}`)).join('\n')
    const blocks: DerivedBlock[] = [{ kind: 'user', id: 'u1', text: 'prompt', images: [] }]
    const diff: DiffView = {
      path: 'f.go',
      before: file(20, 9, 'gone'),
      after: file(20, 9, 'here'),
      afterId: 'u1',
    }
    const index = idx(blocks, [diff])
    const region = index[0].regions.find((r) => r.label === 'diff')
    expect(region?.text).toBe('f.go\n@@ -7,7 +7,7 @@\nl7\nl8\nl9\ngone\nhere\nl11\nl12\nl13')

    // hits outside the painted hunks never appear
    expect(matchBlocks(index, 'l2')).toEqual([])
    expect(matchBlocks(index, 'l20')).toEqual([])
    expect(matchBlocks(index, 'here')[0]).toMatchObject({ blockId: 'u1', label: 'diff' })
  })

  it('skips a diff whose sides match', () => {
    // the card paints nothing for unchanged content, not even the path
    const blocks: DerivedBlock[] = [{ kind: 'user', id: 'u1', text: 'prompt', images: [] }]
    const diff: DiffView = { path: 'f.go', before: 'same', after: 'same', afterId: 'u1' }
    expect(idx(blocks, [diff])[0].regions.map((r) => r.label)).toEqual(['user'])
  })

  it('skips a composing call that paints no input', () => {
    // the card shows the header alone until tool.start delivers the input
    const blocks: DerivedBlock[] = [
      {
        kind: 'assistant',
        id: 'a1',
        thinking: [],
        parts: [{ kind: 'call', call: { outputs: [], id: 'call_1', name: 'Bash' } }],
      },
    ]
    expect(textsOf(blocks)).toEqual(['Bash'])
    expect(matchBlocks(idx(blocks), 'undefined')).toEqual([])
  })

  it('skips edit ops that replace text with itself', () => {
    // a self-replacing op paints no fragment diff
    const blocks: DerivedBlock[] = [
      {
        kind: 'assistant',
        id: 'a1',
        thinking: [],
        parts: [
          {
            kind: 'call',
            call: {
              id: 'call_1',
              outputs: [],
              name: 'edit',
              input: {
                path: 'main.go',
                edits: [
                  { oldText: 'alpha', newText: 'alpha' },
                  { oldText: 'old', newText: 'new' },
                ],
              },
            },
          },
        ],
      },
    ]
    expect(textsOf(blocks)).toEqual(['edit\nmain.go\nold\nnew'])
  })
})

describe('matching', () => {
  const blocks: DerivedBlock[] = [
    { kind: 'user', id: 'u1', text: 'test the tester', images: [] },
    { kind: 'user', id: 'u2', text: 'test again', images: [] },
  ]

  it('matches case-insensitively with distinct per-block positions', () => {
    const matches = matchBlocks(idx(blocks), 'TeSt')
    expect(matches).toHaveLength(3)
    expect(matches[0]).toMatchObject({ blockId: 'u1', at: 0 })
    expect(matches[1]).toMatchObject({ blockId: 'u1', at: 9 })
    expect(matches[2]).toMatchObject({ blockId: 'u2', at: 0 })
  })

  it('answers blank queries and misses with no matches', () => {
    expect(matchBlocks(idx(blocks), '')).toEqual([])
    expect(matchBlocks(idx(blocks), '   ')).toEqual([])
    expect(matchBlocks(idx(blocks), 'zzz')).toEqual([])
  })

  it('marks the hit inside a flattened one-line snippet', () => {
    const text = `head\n${'x'.repeat(60)}\nneedle\n${'y'.repeat(60)}`
    const blocks: DerivedBlock[] = [{ kind: 'user', id: 'u1', text, images: [] }]
    const [m] = matchBlocks(idx(blocks), 'needle')
    expect(m.snippet.startsWith('…')).toBe(true)
    expect(m.snippet.endsWith('…')).toBe(true)
    expect(m.snippet).not.toContain('\n')
    expect(m.snippet.slice(m.markAt, m.markEnd)).toBe('needle')
  })

  it('marks the later of repeated hits flattening pulled together', () => {
    // the gap's whitespace run collapses, putting the second hit's flattened
    // offset exactly at the first hit's end, where a re-search would grab the
    // earlier match
    const text = 'hello   hello world'
    const blocks: DerivedBlock[] = [{ kind: 'user', id: 'u1', text, images: [] }]
    const matches = matchBlocks(idx(blocks), 'hello ')
    expect(matches).toHaveLength(2)
    expect(matches[0]).toMatchObject({ at: 0, markAt: 0, markEnd: 6 })
    expect(matches[1]).toMatchObject({ at: 8, markAt: 6, markEnd: 12 })
    expect(matches[1].snippet.slice(6, 12)).toBe('hello ')
  })

  it('keeps a non-empty mark when flattening rewrites the hit', () => {
    // a pasted query can carry the very whitespace run flattening removes,
    // leaving the hit impossible to re-locate inside the snippet
    const text = 'fix  the bug'
    const blocks: DerivedBlock[] = [{ kind: 'user', id: 'u1', text, images: [] }]
    const [m] = matchBlocks(idx(blocks), 'fix  the')
    expect(m.snippet).toBe('fix the bug')
    expect(m.snippet.slice(m.markAt, m.markEnd)).toBe('fix the')
  })

  it('marks a hit at the region start without a leading cut', () => {
    // no leading ellipsis, so the mark needs no shift to land on the hit
    const text = `needle\n${'y'.repeat(60)}`
    const blocks: DerivedBlock[] = [{ kind: 'user', id: 'u1', text, images: [] }]
    const [m] = matchBlocks(idx(blocks), 'needle')
    expect(m.snippet.startsWith('…')).toBe(false)
    expect(m.snippet.endsWith('…')).toBe(true)
    expect(m.snippet.slice(m.markAt, m.markEnd)).toBe('needle')
  })
})

describe('selection helpers', () => {
  const blocks: DerivedBlock[] = [
    { kind: 'user', id: 'u1', text: 'alpha', images: [] },
    { kind: 'user', id: 'u2', text: 'alpha alpha', images: [] },
    { kind: 'user', id: 'u3', text: 'alpha', images: [] },
  ]
  const matches = matchBlocks(idx(blocks), 'alpha')

  it('nearestFrom takes the first hit at or after the anchor row', () => {
    expect(matches[nearestFrom(matches, { blockIdx: 0, region: 0, at: 0 })]).toMatchObject({
      blockId: 'u1',
    })
    expect(matches[nearestFrom(matches, { blockIdx: 1, region: 0, at: 0 })]).toMatchObject({
      blockId: 'u2',
    })
    // nothing at or after the reading position folds to the latest result
    expect(matches[nearestFrom(matches, { blockIdx: 4, region: 0, at: 0 })]).toMatchObject({
      blockId: 'u3',
    })
  })

  it('nearestFrom picks the survivor at or after a vanished hit', () => {
    expect(matches[nearestFrom(matches, matches[0])]).toMatchObject({ blockId: 'u1' })
    expect(matches[nearestFrom(matches, { ...matches[0], blockIdx: 2 })]).toMatchObject({
      blockId: 'u3',
    })
    expect(matches[nearestFrom(matches, matches[3])]).toMatchObject({ blockId: 'u3' })
  })

  it('nearestFrom folds to the latest survivor past a vanished tail', () => {
    // a rewind removes the tail block: its stale position anchors past every
    // survivor, so the latest one takes over instead of the first
    expect(matches[nearestFrom(matches, { blockIdx: 3, region: 0, at: 0 })]).toMatchObject({
      blockId: 'u3',
    })
  })

  it('nearestFrom crosses a gap to the hit after the vanished one', () => {
    const gapped = matchBlocks(
      idx([
        { kind: 'user', id: 'u1', text: 'alpha', images: [] },
        { kind: 'user', id: 'u2', text: 'nothing here', images: [] },
        { kind: 'user', id: 'u3', text: 'alpha', images: [] },
      ]),
      'alpha',
    )
    expect(gapped.map((m) => m.blockIdx)).toEqual([0, 2])
    expect(gapped[nearestFrom(gapped, { ...gapped[0], blockIdx: 1 })]).toMatchObject({
      blockId: 'u3',
    })
  })

  it('sameMatch compares coordinates', () => {
    expect(sameMatch(matches[0], matches[0])).toBe(true)
    expect(sameMatch(matches[0], matches[1])).toBe(false)
    expect(sameMatch(matches[0], matches[3])).toBe(false)
  })
})

describe('buildSearchIndex ordering', () => {
  it('numbers rows by block position so scrolls target rows', () => {
    const entries = [
      messageEntry('e1', undefined, 'user', 'needle one'),
      messageEntry('e2', 'e1', 'assistant', 'needle two'),
    ]
    const blocks = deriveBlocks(['e1', 'e2'], new Map(entries.map((e) => [e.id, e])))
    const index = idx(blocks)
    expect(index.map((b) => [b.id, b.blockIdx])).toEqual([
      ['e1', 0],
      ['e2', 1],
    ])
    const hits = matchBlocks(index, 'needle')
    expect(hits.map((m) => m.blockIdx)).toEqual([0, 1])
  })
})
