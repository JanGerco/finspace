// The `?` sheet — the bindings, said once, where they can be
// found without being remembered.
//
// **It is generated, not written.** The rows come out of `COMMANDS` by looking
// for a `hotkey`, so a binding added to the registry appears here in the same
// commit and one removed cannot leave a line behind claiming a key that does
// nothing. That is the same property the palette's hints have, for the same
// reason: this file is a rendering of the table, never a second copy of it.
//
// What it DOES write out is the four app-level keys — `Ctrl+K`, `Ctrl+Enter`,
// `?`, `Esc` — plus `[` and `]`. Those are not registry rows: they compile to
// no tool call and `useHotkeys` resolves them directly, so the honest thing is
// to state them here beside the generated ones rather than invent registry
// entries whose only purpose is to be listed.
//
// The surface is the palette's: the same portal, the same `.menu` shell, the
// same backdrop and the same dismissal. A help sheet that looked like a
// different app would be one more thing to learn.

import type { JSX } from 'react'
import { createPortal } from 'react-dom'
import { boundCommands, COMMAND_GROUP_LABELS } from '@shared/workspace'
import type { Command, CommandGroup } from '@shared/workspace'

export interface HotkeyHelpProps {
  open: boolean
  onClose: () => void
}

/** The keys that are not workspace actions, so are not in the registry. */
const APP_KEYS: readonly { keys: string; what: string }[] = [
  { keys: 'Ctrl+K', what: 'Open the command palette' },
  { keys: 'Ctrl+Enter', what: 'Jump to the agent' },
  { keys: '[  ]', what: 'Step the desk timeframe' },
  { keys: '?', what: 'This list' },
  { keys: 'Esc', what: 'Close what is open, or stop the turn' },
]

export function HotkeyHelp({ open, onClose }: HotkeyHelpProps): JSX.Element | null {
  if (!open) return null

  // `boundCommands` and not a filter over `COMMANDS`: the digit chords belong
  // to the market rows now, which are built from the loaded universe rather
  // than declared in the registry. `useHotkeys` resolves a chord through the
  // same function, so a binding still cannot be listed here without being the
  // key that actually fires.
  const bound = boundCommands()

  // Grouped in registry order, so the sheet reads in the same order as the
  // palette does. A `Map` because insertion order is the ordering.
  const groups = new Map<CommandGroup, (Command & { hotkey: string })[]>()
  for (const command of bound) {
    const held = groups.get(command.group)
    if (held === undefined) groups.set(command.group, [command])
    else held.push(command)
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-[rgb(var(--bg)/0.72)] pt-[10vh]"
      onMouseDown={onClose}
      data-testid="hotkey-help-overlay"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        className="menu flex w-[420px] max-w-[90vw] flex-col gap-1 p-2"
        // The backdrop dismisses; the sheet itself does not.
        onMouseDown={(event) => event.stopPropagation()}
        data-testid="hotkey-help"
      >
        <div className="rail-section">
          <span className="t-label">Keys</span>
        </div>
        {APP_KEYS.map((row) => (
          <Row key={row.keys} keys={row.keys} what={row.what} />
        ))}

        {[...groups].map(([group, commands]) => (
          <div key={group}>
            <div className="rail-section mt-1">
              <span className="t-label">{COMMAND_GROUP_LABELS[group]}</span>
            </div>
            {commands.map((command) => (
              <Row key={command.id} keys={command.hotkey} what={command.title} />
            ))}
          </div>
        ))}

        <p className="t-hint px-2">(esc closes)</p>
      </div>
    </div>,
    document.body,
  )
}

function Row({ keys, what }: { keys: string; what: string }): JSX.Element {
  return (
    <div className="menu-item w-full" data-testid={`hotkey-help-row-${keys}`}>
      <span className="menu-item-label">{what}</span>
      <span className="menu-item-hint">{keys}</span>
    </div>
  )
}
