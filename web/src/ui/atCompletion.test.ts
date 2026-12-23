import { describe, expect, it } from 'vitest'

import { atTokenBefore } from './atCompletion'

describe('atTokenBefore', () => {
  const cases: {
    name: string
    text: string
    caret?: number
    want: { start: number; query: string } | null
  }[] = [
    { name: 'no token without @', text: 'fix the bug', want: null },
    {
      name: 'token opens at line start',
      text: '@src/ma',
      caret: 7,
      want: { start: 0, query: 'src/ma' },
    },
    {
      name: 'token opens after whitespace',
      text: 'see @pkg/mod',
      caret: 12,
      want: { start: 4, query: 'pkg/mod' },
    },
    { name: 'mid-word @ is prose', text: 'email me@home', caret: 13, want: null },
    {
      name: 'internal @ stays in query',
      text: '@user@host/src',
      caret: 14,
      want: { start: 0, query: 'user@host/src' },
    },
    {
      name: 'caret after internal @',
      text: '@src/foo@',
      caret: 9,
      want: { start: 0, query: 'src/foo@' },
    },
    {
      name: 'internal @ then whitespace closes',
      text: '@a@b c',
      caret: 6,
      want: null,
    },
    {
      name: 'opener after prose mention',
      text: 'email me@ @src',
      caret: 14,
      want: { start: 10, query: 'src' },
    },
    {
      name: 'query stops at the caret',
      text: '@src/main.rs extra',
      caret: 12,
      want: { start: 0, query: 'src/main.rs' },
    },
    { name: 'whitespace in the token closes it', text: '@src main', caret: 9, want: null },
    { name: 'bare @ completes everything', text: '@', caret: 1, want: { start: 0, query: '' } },
  ]

  for (const tc of cases) {
    it(tc.name, () => {
      expect(atTokenBefore(tc.text, tc.caret ?? tc.text.length)).toEqual(tc.want)
    })
  }
})
