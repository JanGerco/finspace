// The palette — one input at two speeds.
//
// What is typed is parsed as a command first. If it parses, Enter dispatches a
// `ToolCall` against the shared reducer with no model in the loop; if it does
// not, the same text goes to the agent verbatim. The user never chooses a
// surface — the fast path is simply fast when it can be.
//
// **Why this is not built on `Menu.tsx`.** A menu walks focus between its
// items; a palette cannot, because focus has to stay in the text field for the
// next keystroke to keep filtering. So this is a combobox — the input owns
// focus and `aria-activedescendant` names the highlighted row — which is a
// different control, not a second menu primitive. What IS reused is everything
// that would have been duplicated: the `.menu` surface and `.menu-item` rows,
// the portal (a fixed overlay drawn from inside a clipped grid is a clipped
// overlay), and dismissal on Escape and on a click outside.
//
// **Dispatch arrives as a prop**, never from the store. That is what lets the
// whole surface be tested against a fake reducer, and what makes the wiring
// step a one-line pass of `applyAgentCall`.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { JSX, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { clsx } from 'clsx'
import { availableCommands, COMMAND_GROUP_LABELS, searchCommands } from '@shared/workspace'
import type { Command, CommandContext, ToolCall, ToolResult } from '@shared/workspace'
import { parseCommand } from '@/lib/command-grammar'

/** Recents kept. Five is a screen's worth above the fold without pushing the
 *  rest of the registry out of sight. */
const RECENTS = 5

export interface CommandPaletteProps {
  open: boolean
  onClose: () => void
  ctx: CommandContext
  /**
   * Where a compiled call goes. Returns the reducer's result so a refusal can
   * be shown here instead of the palette closing on a lie — failures are
   * values, and this is the surface that has to read one.
   */
  onDispatch: (call: ToolCall) => ToolResult
  /** The fall-through. The text goes to the agent exactly as typed. */
  onAgent: (text: string) => void
  /** A turn is already in flight; the agent row says so rather than queueing. */
  agentBusy?: boolean
  /** Recents survive a session, not a process. The caller may seed them. */
  initialRecents?: readonly string[]
}

/** A row the user can land on. The direct row is the parsed line itself; the
 *  agent row is always last when there is text to send. */
type Row =
  | { kind: 'direct'; id: string; label: string; call: ToolCall }
  | { kind: 'command'; id: string; command: Command }
  | { kind: 'agent'; id: string; text: string }

export function CommandPalette({
  open,
  onClose,
  ctx,
  onDispatch,
  onAgent,
  agentBusy = false,
  initialRecents = [],
}: CommandPaletteProps): JSX.Element | null {
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const [recents, setRecents] = useState<readonly string[]>(initialRecents)
  const [refusal, setRefusal] = useState<string | null>(null)

  const inputRef = useRef<HTMLInputElement>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)

  // Every open starts clean. A palette that remembers the last query makes the
  // second use slower than the first, which is the opposite of the point.
  useEffect(() => {
    if (!open) return
    setQuery('')
    setAt(0)
    setRefusal(null)
    inputRef.current?.focus()
  }, [open])

  const parsed = useMemo(() => parseCommand(query, ctx), [query, ctx])

  const rows = useMemo<Row[]>(() => {
    const text = query.trim()
    // The query reaches `availableCommands` as well as `searchCommands`, and it
    // has to: the market rows are not a list waiting to be filtered, they are
    // looked UP in a universe several hundred long. Everything else is filtered
    // afterwards exactly as it always was.
    const offered = availableCommands(ctx, text)

    const matched =
      text === ''
        ? ordered(offered, recents)
        : searchCommands(offered, text).map((command) => ({
            kind: 'command' as const,
            id: command.id,
            command,
          }))

    const head: Row[] =
      parsed.kind === 'call'
        ? [{ kind: 'direct', id: '__direct', label: parsed.label, call: parsed.call }]
        : []

    // The agent row is last and always present once there is text: the promise
    // is that ANY line is sendable, not that the recognised ones are.
    const tail: Row[] = text === '' ? [] : [{ kind: 'agent', id: '__agent', text }]

    // The direct row and the registry row for the same action would be two ways
    // to say one thing, one line apart. The typed one wins.
    const deduped =
      parsed.kind === 'call'
        ? matched.filter((row) => row.kind !== 'command' || !sameCall(row.command, ctx, parsed.call))
        : matched

    return [...head, ...deduped, ...tail]
  }, [ctx, query, recents, parsed])

  // The highlight is an index into a list that changes on every keystroke, so
  // it is clamped rather than trusted.
  const active = rows.length === 0 ? -1 : Math.min(at, rows.length - 1)

  const run = useCallback(
    (row: Row): void => {
      if (row.kind === 'agent') {
        onAgent(row.text)
        onClose()
        return
      }

      const call = row.kind === 'direct' ? row.call : row.command.build(ctx)
      if (call === null) return

      const result = onDispatch(call)

      // A refusal keeps the palette open with the reason on it. Closing on a
      // failure would leave someone who typed a command with nothing but a desk
      // that did not change.
      if (!result.ok) {
        setRefusal(result.message)
        return
      }

      if (row.kind === 'command') {
        setRecents((was) => [row.command.id, ...was.filter((id) => id !== row.command.id)].slice(0, RECENTS))
      }
      onClose()
    },
    [ctx, onAgent, onClose, onDispatch],
  )

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    switch (event.key) {
      case 'Escape':
        event.stopPropagation()
        onClose()
        return
      case 'ArrowDown':
        event.preventDefault()
        setAt((was) => (rows.length === 0 ? 0 : (Math.min(was, rows.length - 1) + 1) % rows.length))
        return
      case 'ArrowUp':
        event.preventDefault()
        setAt((was) =>
          rows.length === 0 ? 0 : (Math.min(was, rows.length - 1) - 1 + rows.length) % rows.length,
        )
        return
      case 'Enter': {
        event.preventDefault()
        const row = rows[active]
        if (row !== undefined) run(row)
        return
      }
      case 'Tab':
        // Nothing else in the overlay takes focus: the rows are options, not
        // buttons. Swallowing Tab is the whole trap.
        event.preventDefault()
        return
      default:
        return
    }
  }

  if (!open) return null

  const blocked = parsed.kind === 'blocked' ? parsed.message : null

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-[rgb(var(--bg)/0.72)] pt-[14vh]"
      // A click on the backdrop dismisses; a click on the surface does not.
      onMouseDown={(event) => {
        if (!surfaceRef.current?.contains(event.target as Node)) onClose()
      }}
      data-testid="command-overlay"
    >
      <div
        ref={surfaceRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="menu flex w-[520px] max-w-[90vw] flex-col gap-1 p-2"
        onKeyDown={onKeyDown}
        data-testid="command-palette"
      >
        <input
          ref={inputRef}
          className="field w-full"
          role="combobox"
          aria-expanded
          aria-controls="command-rows"
          aria-activedescendant={active >= 0 ? `command-row-${rows[active]?.id}` : undefined}
          aria-label="Command or instruction"
          placeholder="chart eth 4h · tile grid · or just ask"
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setAt(0)
            setRefusal(null)
          }}
          data-testid="command-input"
        />

        {blocked === null ? null : (
          <p className="t-hint px-2 text-[rgb(var(--warn))]" data-testid="command-blocked">
            {blocked}
          </p>
        )}
        {refusal === null ? null : (
          <p className="t-hint px-2 text-[rgb(var(--alert))]" data-testid="command-refusal">
            {refusal}
          </p>
        )}

        <div
          id="command-rows"
          role="listbox"
          aria-label="Commands"
          className="max-h-[46vh] overflow-y-auto"
        >
          {rows.map((row, index) => (
            <PaletteRow
              key={row.id}
              row={row}
              active={index === active}
              // A header above the first row of each group, but only in the
              // resting list — while searching, the ranking IS the order and a
              // header would cut it into pieces that are no longer sorted.
              header={query.trim() === '' ? headerFor(rows, index, recents) : null}
              onPick={() => run(row)}
              onHover={() => setAt(index)}
            />
          ))}

          {rows.length === 0 ? (
            <p className="t-hint px-2 py-1" data-testid="command-empty">
              Nothing matches. Press Escape.
            </p>
          ) : null}
        </div>

        <p className="t-hint px-2">
          {agentBusy
            ? '(a turn is already running — sending will queue behind it)'
            : '(enter runs · ↑↓ moves · esc closes)'}
        </p>
      </div>
    </div>,
    document.body,
  )
}

/* -------------------------------------------------------------------- rows */

function PaletteRow({
  row,
  active,
  header,
  onPick,
  onHover,
}: {
  row: Row
  active: boolean
  header: string | null
  onPick: () => void
  onHover: () => void
}): JSX.Element {
  const label =
    row.kind === 'direct' ? row.label : row.kind === 'agent' ? row.text : row.command.title

  const hint =
    row.kind === 'direct'
      ? 'run'
      : row.kind === 'agent'
        ? 'ask the agent'
        : (row.command.hotkey ?? '')

  return (
    <>
      {header === null ? null : (
        <div className="rail-section mt-1 first:mt-0">
          <span className="t-label">{header}</span>
        </div>
      )}
      <div
        role="option"
        id={`command-row-${row.id}`}
        aria-selected={active}
        className={clsx(
          'menu-item w-full',
          active && 'bg-[rgb(var(--bg-selected))] text-[rgb(var(--fg))]',
        )}
        onMouseMove={onHover}
        onClick={onPick}
        data-testid={`command-row-${row.id}`}
      >
        <span className="menu-item-label">{label}</span>
        {hint === '' ? null : <span className="menu-item-hint">{hint}</span>}
      </div>
    </>
  )
}

/* ----------------------------------------------------------------- helpers */

/** Recents first, then the registry's own order. A command in both appears
 *  once, at the top — the recents list is a shortcut, not a second copy. */
function ordered(commands: readonly Command[], recents: readonly string[]): Row[] {
  const byId = new Map(commands.map((command) => [command.id, command]))
  const recent = recents
    .map((id) => byId.get(id))
    .filter((command): command is Command => command !== undefined)
  const seen = new Set(recent.map((command) => command.id))

  return [...recent, ...commands.filter((command) => !seen.has(command.id))].map((command) => ({
    kind: 'command' as const,
    id: command.id,
    command,
  }))
}

/** The section label for a row, or null when it continues the section above. */
function headerFor(rows: readonly Row[], index: number, recents: readonly string[]): string | null {
  const row = rows[index]
  if (row?.kind !== 'command') return null

  const isRecent = (candidate: Row): boolean =>
    candidate.kind === 'command' && recents.includes(candidate.command.id)

  const previous = rows[index - 1]
  const section = (candidate: Row | undefined): string | null => {
    if (candidate === undefined || candidate.kind !== 'command') return null
    return isRecent(candidate) ? 'Recent' : COMMAND_GROUP_LABELS[candidate.command.group]
  }

  const here = section(row)
  return here === section(previous) ? null : here
}

/** Does this registry row compile to the same call the typed line did? Compared
 *  by value, because two builders may legitimately produce one call. */
function sameCall(command: Command, ctx: CommandContext, call: ToolCall): boolean {
  const built = command.build(ctx)
  if (built === null) return false
  return built.name === call.name && JSON.stringify(built.input) === JSON.stringify(call.input)
}
