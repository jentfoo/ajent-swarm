import type { RewindKind } from '../api/types'

// Rewind rows speak one visual language on every surface: a kind tag (or its
// color on a dot), the row label, and a relative age. These helpers are the
// single transcription of that agreement, so the desktop tree and the mobile
// flat list never drift apart.

// kindLabel names one rewind row's kind the way both pickers read it.
export function kindLabel(kind: RewindKind): string {
  switch (kind) {
    case 'user':
      return 'user'
    case 'assistant':
      return 'reply'
    case 'compaction':
      return 'compaction'
    default:
      return kind
  }
}

// kindClass colors a row after ajent's marks: user turns carry the accent,
// replies read as plain text, compactions and unknown kinds stay muted.
export function kindClass(kind: RewindKind): string {
  switch (kind) {
    case 'user':
      return 'kind-user'
    case 'assistant':
      return 'kind-assistant'
    default:
      return 'kind-compaction'
  }
}
