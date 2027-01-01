// Text form of a tool call's arguments, the one both the card body and the
// transcript find read, so search matches what the card paints.
import type { EditInput } from './editInput'
import { parseEditInput } from './editInput'
import type { ToolResultView } from '../state/eventApplier'

// toolInputView classifies a call's arguments the way the card renders them:
// edit calls as parsed ops, everything else as text to pretty-print.
// Undefined for a name the edit parser rejects as edit input.
export function toolInputView(
  name: string | undefined,
  input: unknown,
): { kind: 'edit'; edit: EditInput } | { kind: 'text'; text: string } {
  const edit = name === 'edit' ? parseEditInput(input) : undefined
  if (edit !== undefined) return { kind: 'edit', edit }
  return { kind: 'text', text: prettyInput(input) }
}

// toolOutputText is a result's display body: the upstream fault-location
// notice when one rode the failure, else the joined text.
export function toolOutputText(result: ToolResultView | undefined): string {
  if (result === undefined) return ''
  return result.fault ?? result.text
}

// asObject narrows a decoded argument object, undefined for anything else.
export function asObject(v: unknown): Record<string, unknown> | undefined {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined
  return v as Record<string, unknown>
}

// prettyInput renders arguments readably: strings verbatim, objects and arrays
// two-space indented. A value JSON cannot express (cyclic) degrades to String.
export function prettyInput(input: unknown): string {
  if (typeof input === 'string') return input
  try {
    const text = JSON.stringify(input, null, 2)
    return text === undefined ? String(input) : text
  } catch {
    return String(input)
  }
}

// unquoteJSON unwraps a JSON string that itself holds JSON, how a model
// double-encodes an argument it should have sent as an object or array. Any
// other string comes back as is. The decoder lives beside editInput's parse
// tolerance; re-exported here for the card and search readers.
export { unquoteJSON } from './editInput'
