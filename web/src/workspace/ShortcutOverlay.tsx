import { ModalShell } from '../ui/ModalShell'
import type { WorkspaceMode } from '../state/layoutProfile'

const focusBindings: [string, string][] = [
  ['j / k', 'move through the queue'],
  ['Enter', 'open the highlighted row'],
  ['r', 'mark reviewed'],
  ['1 – 9', 'jump by position'],
  ['Esc', 'interrupt the stream, clear a selection, else focus the rail'],
  ['Esc ×2', 'while idle, open the rewind picker'],
  ['Ctrl/⌘+click', 'toggle rows into a selection'],
  ['Shift+click', 'range from the last clicked row'],
  ['right-click', 'act on the selection through the menu'],
  ['drag', 'drop a row on another to group them'],
  ['?', 'toggle this overlay'],
]

const tileBindings: [string, string][] = [
  ['Esc', "interrupt the focused pane's stream"],
  ['Esc ×2', 'while idle, open the rewind picker'],
  ['Mod+\\', 'split right'],
  ['Mod+Shift+\\', 'split down'],
  ['Mod+Arrows', 'move pane focus'],
  ['Alt+Arrows', 'resize'],
  ['1 – 9', 'jump to pane'],
  ['← / →', "walk a pane's tabs, Enter opens one"],
  ['drag', 'move tabs, drop on an edge to split'],
  ['Alt+drag', 'drop on a tab to group them'],
  ['?', 'toggle this overlay'],
]

// Dialog affordances shared by both modes: the ✕ every closable modal shows,
// and the digits a focused pane's head options card answers.
const dialogBindings: [string, string][] = [
  ['Esc / ✕', 'close a centered modal'],
  ['1 – 9', "answer the head dialog's option (focused pane)"],
]

// Composer bindings, shared by both modes: the session composer behaves the
// same in a focused pane or a tile. The arrows browse the recall list a
// Ctrl+R accept leaves behind. Alt+Up pops the newest queued prompt back for
// editing while composing, ajent's editor gesture. Tab and the kill/yank
// chords carry the TUI editor keys over (ajent docs/features/tui.md).
const composerBindings: [string, string][] = [
  ['Tab', 'complete @paths and /commands'],
  ['Ctrl+R', "search the viewed session's sent prompts"],
  ['↑ / ↓', 'after a search accept, recall older or newer'],
  ['Alt+↑', 'recall the newest queued prompt for editing'],
  ['Ctrl+K', 'clear from the caret to the line end'],
  ['Ctrl+U', 'clear from the line start to the caret'],
  ['Ctrl+Y', 'restore what the last clear removed, one level'],
]

// BindingTable renders one shortcut list, the overlay shows the mode's own
// bindings, then the composer and dialog affordances both modes share.
function BindingTable({ bindings }: { bindings: [string, string][] }) {
  return (
    <table className="shortcut-table">
      <tbody>
        {bindings.map(([keys, what]) => (
          <tr key={keys}>
            <td className="mono">{keys}</td>
            <td>{what}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

// ShortcutOverlay is the one keyboard map shared by both workspace modes, ?
// toggles it while Escape and clicks outside close it through ModalShell,
// which also holds the workspace's own bindings down while it shows. The ?
// press rides the shell's listener, so it answers only while this overlay is
// the topmost layer, never as a chord or a press claimed elsewhere. A visible
// ✕ joins Escape for pointer users who never learned the convention.
export function ShortcutOverlay({ mode, onClose }: { mode: WorkspaceMode; onClose: () => void }) {
  const bindings = mode === 'tile' ? tileBindings : focusBindings
  return (
    <ModalShell
      label="Keyboard shortcuts"
      className="shortcut-card"
      showClose
      onClose={onClose}
      onKey={(ev) => {
        if (ev.key === '?') onClose()
      }}
    >
      <h2 className="modal-title">Keyboard shortcuts</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        {mode === 'tile' ? 'Tile mode' : 'Focused mode'} · Mod is Ctrl or ⌘
      </p>
      <BindingTable bindings={bindings} />
      <h3 className="section-title">Prompt composer</h3>
      <BindingTable bindings={composerBindings} />
      <h3 className="section-title">Dialogs</h3>
      <BindingTable bindings={dialogBindings} />
    </ModalShell>
  )
}
