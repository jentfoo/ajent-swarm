// The prompt field's @-path completion tokenizer, one pure helper shared by
// tests and the component.
interface AtToken {
  start: number // index of the '@' opening the token
  query: string // text between '@' and the caret, whitespace-free
}

// atTokenBefore finds the @-path token the caret sits in, or null. The token
// is the whitespace-free run ending at the caret and must open with '@', so a
// path query may hold at signs while prose mentions like "email me@" stay
// closed.
export function atTokenBefore(text: string, caret: number): AtToken | null {
  const upto = text.slice(0, Math.max(0, Math.min(caret, text.length)))
  const m = /\S*$/.exec(upto)
  if (m === null || m[0][0] !== '@') return null
  return { start: m.index, query: m[0].slice(1) }
}
