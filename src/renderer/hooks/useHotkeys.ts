// Direct hotkeys — the fastest of the two speeds.
//
// The bindings themselves are NOT here. A chord is looked up in the command
// registry, so the key that fires and the hint the palette prints are the same
// row of the same table and cannot drift apart. What is here is the mapping
// from a keystroke to a chord string, and the four app-level keys (`Ctrl+K`,
// `Ctrl+Enter`, `?`, `Esc`) that are not workspace actions at all.
//
// The conventions are `useAltHeld`'s, and they are worth repeating because each
// one is a bug someone already had:
//
//   * **Read modifier state, not key names.** `Ctrl+Shift+1` arrives with
//     `key: '!'` on a US layout and something else again elsewhere. `code` is
//     the physical key and is the only stable thing to match a digit on.
//   * **Swallow what the OS or the browser would steal.** Ctrl+digit switches
//     tabs in Chromium and Ctrl+K opens its search bar; every handled chord
//     calls `preventDefault`, INCLUDING one whose command has nothing to do
//     right now — half-claiming a key is worse than not claiming it.
//   * **Never claim `Alt`.** It is the drag-anywhere modifier, and it
//     `preventDefault`s bare presses to keep Windows off a menu bar that does
//     not exist. Any Alt chord would flip the desk into grab-anywhere mode
//     while it was held, so an Alt press ends resolution immediately.
//
// There is no blur or visibilitychange listener, and that is deliberate rather
// than an omission: this hook holds no state between keystrokes, so there is
// nothing a lost focus could strand. A chord that ever needs a held key needs
// that listener on the same day.

import { useEffect } from 'react'
import { TIMEFRAMES } from '@shared/primitives'
import { commandForHotkey } from '@shared/workspace'
import type { Command, CommandContext, ToolCall } from '@shared/workspace'

/* ----------------------------------------------------------------- chords */

/** The parts of a KeyboardEvent this module reads. Narrowed so the resolver is
 *  a pure function a test can call with an object literal. */
export interface KeyLike {
  key: string
  code: string
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
}

/**
 * A keystroke as the registry spells it: `Ctrl+1`, `Ctrl+Shift+4`, `P`.
 *
 * Only digits and letters produce a chord — those are the whole vocabulary of
 * `Command.hotkey`, and refusing everything else keeps a stray `Ctrl+;` from
 * matching a row nobody meant to write.
 */
export function chordOf(event: KeyLike): string | null {
  if (event.altKey) return null

  const digit = /^Digit([1-9])$/.exec(event.code)
  const letter = /^Key([A-Z])$/.exec(event.code)
  const name = digit?.[1] ?? letter?.[1]
  if (name === undefined) return null

  const parts: string[] = []
  // Cmd on a Mac reaches the same commands as Ctrl. The registry spells one of
  // them, so both normalize to it rather than the table carrying two rows.
  if (event.ctrlKey || event.metaKey) parts.push('Ctrl')
  if (event.shiftKey) parts.push('Shift')
  parts.push(name)
  return parts.join('+')
}

/* ---------------------------------------------------------------- actions */

export type HotkeyAction =
  | { kind: 'none' }
  | { kind: 'open-palette' }
  | { kind: 'close-palette' }
  | { kind: 'open-help' }
  | { kind: 'close-help' }
  | { kind: 'cancel-turn' }
  | { kind: 'focus-composer' }
  /** A registry row. Its `build` may still return null — the key is claimed
   *  either way, so a desk already on BTC does not let Ctrl+1 through to the
   *  browser. */
  | { kind: 'command'; command: Command }
  | { kind: 'step-timeframe'; delta: -1 | 1 }

export interface ResolveOptions {
  paletteOpen: boolean
  /** The `?` overlay is up. It is not modal — it takes only Escape. */
  helpOpen: boolean
  /** The keystroke landed in a text field. Bare keys are suppressed there —
   *  `P` in the middle of an instruction is a letter, not a pin. Chords with
   *  Ctrl still fire, which is what lets Ctrl+K open the palette from inside
   *  the composer. */
  typing: boolean
}

/**
 * One keystroke into one intention. Pure, so the table of bindings can be
 * tested without a DOM.
 */
export function resolveHotkey(event: KeyLike, options: ResolveOptions): HotkeyAction {
  if (event.altKey) return { kind: 'none' }

  // Escape unwinds what is on top, innermost first, and only reaches the turn
  // when there is nothing in the way. An Escape that stopped a running turn
  // because a help sheet happened to be open would be the worst kind of
  // surprise — the one that costs 20 seconds of work.
  if (event.key === 'Escape') {
    if (options.paletteOpen) return { kind: 'close-palette' }
    if (options.helpOpen) return { kind: 'close-help' }
    return { kind: 'cancel-turn' }
  }

  const ctrl = event.ctrlKey || event.metaKey

  if (ctrl && (event.code === 'Enter' || event.code === 'NumpadEnter')) {
    return { kind: 'focus-composer' }
  }

  // Ctrl+K is not in the registry: opening the palette is not a workspace
  // action and compiles to no tool call.
  if (ctrl && event.code === 'KeyK') return { kind: 'open-palette' }

  const chord = chordOf(event)
  if (chord !== null && !(options.typing && !ctrl)) {
    const command = commandForHotkey(chord)
    if (command !== undefined) return { kind: 'command', command }
  }

  // `?`, matched on the CHARACTER rather than a chord, because it is Shift+/ on
  // a US layout, Shift+, on a German one and its own key elsewhere — the whole
  // point of this binding is that it is the glyph, wherever that lives. It is
  // not in the registry for the same reason `Ctrl+K` is not: opening a help
  // sheet is not a workspace action and compiles to no tool call.
  if (!options.typing && !ctrl && event.key === '?') {
    return options.helpOpen ? { kind: 'close-help' } : { kind: 'open-help' }
  }

  if (!options.typing && !ctrl && !event.shiftKey) {
    if (event.key === '[') return { kind: 'step-timeframe', delta: -1 }
    if (event.key === ']') return { kind: 'step-timeframe', delta: 1 }
  }

  return { kind: 'none' }
}

/* ------------------------------------------------------------- timeframes */

/**
 * The neighbouring timeframe, as a call — or null at either end.
 *
 * `TIMEFRAMES` is ordered shortest to longest and says pickers may rely on it,
 * so stepping is an index move. It does NOT wrap: `]` off the end of 1d landing
 * back on 1m would be a jump the hand did not ask for, and the two ends are
 * where a repeated keypress naturally comes to rest.
 */
export function stepTimeframeCall(ctx: CommandContext, delta: -1 | 1): ToolCall | null {
  const at = TIMEFRAMES.indexOf(ctx.workspace.context.timeframe)
  const next = TIMEFRAMES[at + delta]
  if (at === -1 || next === undefined) return null
  return { name: 'set_workspace_context', input: { timeframe: next } }
}

/* ------------------------------------------------------------------ hook */

/** True for anything that eats a bare letter: a field, a textarea, an editable
 *  region, or a select. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

export interface HotkeyBindings {
  ctx: CommandContext
  paletteOpen: boolean
  helpOpen: boolean
  /** Where a compiled call goes — `workspaceStore.applyAgentCall` in the app,
   *  which is the same reducer the agent and the mouse reach. */
  dispatch: (call: ToolCall) => void
  onOpenPalette: () => void
  onClosePalette: () => void
  onOpenHelp: () => void
  onCloseHelp: () => void
  onCancelTurn: () => void
  onFocusComposer: () => void
  /** Off where there is no desk — the home screen has nothing to command. */
  enabled?: boolean
}

/**
 * Listens on `window` in the BUBBLE phase, which is a decision rather than a
 * default: `Menu.tsx` swallows Escape in the document's capture phase so that
 * dismissing a menu does not also dismiss what it was opened from. Listening on
 * the way down would take that Escape away from it.
 */
export function useHotkeys(bindings: HotkeyBindings): void {
  const {
    ctx,
    paletteOpen,
    helpOpen,
    dispatch,
    onOpenPalette,
    onClosePalette,
    onOpenHelp,
    onCloseHelp,
    onCancelTurn,
    onFocusComposer,
    enabled = true,
  } = bindings

  useEffect(() => {
    if (!enabled) return undefined

    function onKeyDown(event: KeyboardEvent): void {
      const action = resolveHotkey(event, {
        paletteOpen,
        helpOpen,
        typing: isTypingTarget(event.target),
      })
      if (action.kind === 'none') return

      // Claimed, therefore swallowed — before deciding whether it has anything
      // to do. See the header: Ctrl+1 must not reach the browser even when the
      // desk is already on that symbol.
      event.preventDefault()

      switch (action.kind) {
        case 'open-palette':
          onOpenPalette()
          return
        case 'close-palette':
          onClosePalette()
          return
        case 'open-help':
          onOpenHelp()
          return
        case 'close-help':
          onCloseHelp()
          return
        case 'cancel-turn':
          onCancelTurn()
          return
        case 'focus-composer':
          onFocusComposer()
          return
        case 'command': {
          const call = action.command.build(ctx)
          if (call !== null) dispatch(call)
          return
        }
        case 'step-timeframe': {
          const call = stepTimeframeCall(ctx, action.delta)
          if (call !== null) dispatch(call)
          return
        }
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    ctx,
    paletteOpen,
    helpOpen,
    dispatch,
    onOpenPalette,
    onClosePalette,
    onOpenHelp,
    onCloseHelp,
    onCancelTurn,
    onFocusComposer,
    enabled,
  ])
}
