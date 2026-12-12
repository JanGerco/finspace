// The action layer.
//
// A user dragging a window and the agent calling `move_window` land in the SAME
// function here. There is exactly one layout system and exactly one place where
// a workspace changes shape; anything that bypasses this file will drift out of
// sync with the other caller within a week.
//
// Every export is pure: `(workspace, args) -> { workspace, result }`, no
// mutation of the input, no I/O, no clock except one injectable timestamp.
// Failures are values — an invalid call returns the workspace UNCHANGED
// alongside a structured error the model can read and correct itself from.

import type { IsoDate, Symbol } from '../primitives'
import { isSymbol, isTimeframe } from '../primitives'
import { commonSymbols, listedSymbol, searchSymbols, symbolUniverse } from '../symbol-universe'
import type { AgentWorkspaceState } from './agent-state'
import { getAgentWorkspaceState } from './agent-state'
import {
  defaultContextBinding,
  describeWindow,
  findTitleConflict,
  resolveWindowContext,
} from './context'
import type { WorkspaceError, WorkspaceErrorIssue } from './errors'
import { issuesFrom, workspaceError } from './errors'
import type { LayoutTemplate, Seam, SplitSide } from './layout'
import { GRID_VIEWPORT_ROWS } from './schemas'
import {
  deskRows,
  enforceMinimumSize,
  findSeams,
  findSlot,
  fitsGrid,
  generateLayout,
  isLayoutTemplate,
  LAYOUT_TEMPLATE_LABELS,
  meetsMinimumSize,
  moveSeam,
  resolveOverlaps,
  splitSlot,
  tileLayout,
} from './layout'
import {
  financialWindowSchema,
  isSymbolScopedWindowType,
  windowPositionSchema,
  WINDOW_CONFIG_PATCH_SCHEMAS,
  WINDOW_CONFIG_SCHEMAS,
  workspaceContextSchema,
  workspaceSchema,
} from './schemas'
import type {
  ArrangeWorkspaceArgs,
  CompareSymbolArgs,
  ConfigureWindowArgs,
  ListSymbolsArgs,
  MoveWindowArgs,
  RemoveWindowArgs,
  RenameWorkspaceArgs,
  ResizeWindowArgs,
  SetWindowContextBindingArgs,
  SetWorkspaceContextArgs,
  ToolCall,
  ToolName,
} from './tools'
import { isToolName, TOOL_ARG_SCHEMAS } from './tools'
import type {
  FinancialWindow,
  FinancialWindowType,
  WindowContextBinding,
  WindowPosition,
  Workspace,
} from './types'
import { DEFAULT_WINDOW_SIZE, MAX_WINDOWS, MIN_WINDOW_SIZE, WINDOW_TYPE_LABELS } from './types'

/* ----------------------------------------------------------------- result */

export interface ToolSuccess {
  ok: true
  /** One line the agent can quote back to the user. It states what actually
   *  happened, which is not always what was asked — a resize below the minimum
   *  reports the size that was applied. */
  summary: string
  /** Windows the call touched, so the agent can chain calls without re-reading. */
  windowIds: string[]
  /** Present only for get_workspace_state — the trimmed view the model reads. */
  state?: AgentWorkspaceState
}

/** Flat, e.g. `{ "error": "WINDOW_NOT_FOUND", "windowId": "win_17" }`. */
export type ToolFailure = { ok: false } & WorkspaceError

export type ToolResult = ToolSuccess | ToolFailure

export interface ToolOutcome {
  workspace: Workspace
  result: ToolResult
}

/**
 * Who is acting.
 *
 * Three, not two, and the third is the one that is easy to miss. A palette
 * command is *user-initiated but explicit* — a hand acting, through a typed
 * line rather than a mouse — and it wants one half of each of the other two:
 *
 *   user     a drag        no-op is SILENT       attributed to the user
 *   command  Ctrl+K        no-op is REFUSED      attributed to the user
 *   agent    a tool call   no-op is REFUSED      attributed to the agent
 *
 * The reason for the split is the audience. A mouse drag that changes nothing
 * needs no sentence — the user watched it not move. A typed command that
 * changes nothing MUST say so or the palette reads as broken. But the agent's
 * refusals are written for a language model ("do not report a resize"), and
 * that copy must never reach a person, so `command` gets the same refusal in
 * the user's words. See `noop`.
 */
export type ReducerOrigin = 'user' | 'command' | 'agent'

/** The one impure input, injected so tests are deterministic. */
export interface ReducerOptions {
  /** Timestamp written to `updatedAt`. Defaults to now. */
  now?: IsoDate
  /** Who is acting — see `ReducerOrigin`. Defaults to 'agent', which is the
   *  strict reading: a caller that does not say who it is gets the refusals
   *  and the attribution the model gets. */
  createdBy?: ReducerOrigin
}

/**
 * What goes in a window's `createdBy` field, which is a two-member enum in
 * `schemas.ts` and stays that way.
 *
 * A window added through the palette was added BY HAND. Recording it as the
 * agent's is the live half of the origin problem: nothing reads the field in
 * the UI today, but telemetry does, and "windows the agent created" would
 * quietly include every window a Ctrl+K put there.
 */
function attribution(options?: ReducerOptions): 'user' | 'agent' {
  return options?.createdBy === 'user' || options?.createdBy === 'command' ? 'user' : 'agent'
}

function ok(workspace: Workspace, summary: string, windowIds: string[] = []): ToolOutcome {
  return { workspace, result: { ok: true, summary, windowIds } }
}

/** Note the workspace passed straight back, unmodified. That is the contract. */
function fail(workspace: Workspace, error: WorkspaceError): ToolOutcome {
  return { workspace, result: { ok: false, ...error } }
}

function nowIso(options?: ReducerOptions): IsoDate {
  return options?.now ?? new Date().toISOString()
}

/* ---------------------------------------------------------------- helpers */

function findWindow(workspace: Workspace, windowId: string): FinancialWindow | undefined {
  return workspace.windows.find((w) => w.id === windowId)
}

function notFound(windowId: string): WorkspaceError {
  return workspaceError('WINDOW_NOT_FOUND', `No window with id "${windowId}".`, { windowId })
}

/** Commit a new window list: re-pack to keep the no-overlap invariant, stamp
 *  updatedAt. Every mutating action ends here, so the invariant cannot be
 *  skipped by adding an action and forgetting to call the packer. */
function commit(
  workspace: Workspace,
  windows: readonly FinancialWindow[],
  options: ReducerOptions | undefined,
  priorityId?: string,
): Workspace {
  return {
    ...workspace,
    windows: resolveOverlaps(windows, priorityId),
    updatedAt: nowIso(options),
  }
}

/**
 * `win_1`, `win_2`, ... — readable at a glance in the model's context, and short
 * enough that re-sending the whole window list every turn stays cheap. Derived
 * from the highest existing number rather than the count, so removing win_2 and
 * creating a new window does not hand out a recycled id the model still
 * remembers from three turns ago.
 */
function nextWindowId(workspace: Workspace): string {
  let max = 0
  for (const window of workspace.windows) {
    const match = /^win_(\d+)$/.exec(window.id)
    if (match) max = Math.max(max, Number(match[1]))
  }
  return `win_${max + 1}`
}

/** The symbol a config names, for the four window types that carry one. */
function configSymbol(config: Record<string, unknown>): Symbol | undefined {
  const value = config['symbol']
  return isSymbol(value) ? value : undefined
}

/* ------------------------------------------------------------ the listing */

/**
 * The one gate between a well-formed ticker and a market that exists.
 *
 * `symbolSchema` checks SHAPE and nothing else — it has to, because it also
 * parses saved desks, and a desk carrying a market the venue delisted last week
 * must still load (`docs/design/symbol-universe.md`, section 4). So membership is
 * checked here instead, at the front door, on every argument that puts a symbol
 * onto the desk.
 *
 * It returns the VENUE's spelling. Resolution is case-insensitive because
 * nothing else in the system can be — Hyperliquid lists `kPEPE`, and a model or
 * a person writing `KPEPE` has named exactly one market, unambiguously. The
 * summary quotes what was resolved, so the correction is never silent.
 *
 * While the universe has not loaded, `listedSymbol` passes anything well-formed
 * and this gate is open. That is the cold-start answer and it is deliberate:
 * see the module doc in `symbol-universe.ts`.
 */
function resolveListed(
  workspace: Workspace,
  symbol: Symbol,
): { ok: true; symbol: Symbol } | { ok: false; error: WorkspaceError } {
  const resolved = listedSymbol(symbol)
  if (resolved !== null) return { ok: true, symbol: resolved }
  return {
    ok: false,
    error: workspaceError(
      'INVALID_ARGUMENTS',
      `${workspace.context.venue} does not list a market called "${symbol}". ` +
        `Call list_symbols to see what it does list — pass a query to search it.`,
    ),
  }
}

/** Resolve `config.symbol` in place, or the refusal. Configs are plain records
 *  by the time they reach here (see `parseConfig`), so this is one branch
 *  rather than six typed ones. */
function resolveConfigSymbol(
  workspace: Workspace,
  config: Record<string, unknown>,
): { ok: true; config: Record<string, unknown> } | { ok: false; error: WorkspaceError } {
  const named = configSymbol(config)
  if (named === undefined) return { ok: true, config }
  const listed = resolveListed(workspace, named)
  if (!listed.ok) return listed
  return { ok: true, config: { ...config, symbol: listed.symbol } }
}

/**
 * Parse a config bag against the schema for its window type.
 *
 * The return type widens the per-type union to a plain record. That widening is
 * deliberate and happens exactly here: the window type is only known at runtime,
 * and everything downstream re-validates through `financialWindowSchema` anyway,
 * so the precise type would be re-derived a line later regardless.
 */
type ConfigParse =
  | { ok: true; config: Record<string, unknown> }
  | { ok: false; issues: WorkspaceErrorIssue[] }

function parseConfig(type: FinancialWindowType, input: unknown): ConfigParse {
  const result = WINDOW_CONFIG_SCHEMAS[type].safeParse(input)
  if (!result.success) return { ok: false, issues: issuesFrom(result.error.issues) }
  return { ok: true, config: result.data }
}

function parseConfigPatch(type: FinancialWindowType, input: unknown): ConfigParse {
  const result = WINDOW_CONFIG_PATCH_SCHEMAS[type].safeParse(input)
  if (!result.success) return { ok: false, issues: issuesFrom(result.error.issues) }
  return { ok: true, config: result.data }
}

function positionOf(window: FinancialWindow): WindowPosition {
  return window.position
}

/**
 * The refusal for a header that would not match its window — see
 * `findTitleConflict` for the rule and the live defect behind it.
 *
 * It lives HERE, beside the state change, rather than in the tool schema:
 * `compare_symbol` (313ec58) is the template. Zod cannot see the resolved
 * context, and a check in tools.ts would cover `create_window` while leaving
 * `configure_window` and every manual mutator (d503f6b) open — the header
 * symbol picker especially, which can falsify a title that was true when it was
 * written.
 *
 * No dedicated error code: `errors.ts` is a closed set and adding to it is a
 * protocol change the agent's prompt has to document. INVALID_ARGUMENTS is
 * honest — the arguments given would put a false header on the desk — and the
 * message carries everything the caller needs to fix it.
 */
function titleRefusal(window: FinancialWindow, windowId?: string): WorkspaceError | undefined {
  const conflict = findTitleConflict(window)
  if (conflict === undefined) return undefined
  return workspaceError(
    'INVALID_ARGUMENTS',
    conflict.message,
    windowId !== undefined ? { windowId } : {},
  )
}

/* ------------------------------------------------------------ createWindow */

export interface CreateWindowInput {
  type: FinancialWindowType
  config?: unknown
  title?: string
  position?: WindowPosition
  contextBinding?: WindowContextBinding
}

export function createWindow(
  workspace: Workspace,
  args: CreateWindowInput,
  options?: ReducerOptions,
): ToolOutcome {
  if (workspace.windows.length >= MAX_WINDOWS) {
    return fail(
      workspace,
      workspaceError(
        'WINDOW_LIMIT_REACHED',
        `The desk already holds ${MAX_WINDOWS} windows. Remove one before adding another.`,
      ),
    )
  }

  // Validate config against THIS type, not the loose tool-level union.
  const configResult = parseConfig(args.type, args.config ?? {})
  if (!configResult.ok) {
    return fail(
      workspace,
      workspaceError('INVALID_CONFIG', `Config is not valid for a "${args.type}" window.`, {
        issues: configResult.issues,
      }),
    )
  }
  const listed = resolveConfigSymbol(workspace, configResult.config)
  if (!listed.ok) return fail(workspace, listed.error)
  const config = listed.config

  const size = DEFAULT_WINDOW_SIZE[args.type]
  let position: WindowPosition
  if (args.position) {
    // Check what was ASKED for, not what the minimum-size clamp would rescue it
    // into: silently sliding a window from column 8 to column 4 hands the caller
    // a different window than it requested. Growing to the type minimum after
    // that is fine — it is a size floor, not a relocation.
    if (!fitsGrid(args.position)) {
      return fail(workspace, outOfRange(args.position))
    }
    position = enforceMinimumSize(args.type, args.position)
  } else {
    position = findSlot(workspace.windows, size)
  }

  const id = nextWindowId(workspace)
  const candidate = {
    id,
    type: args.type,
    title: args.title,
    position,
    config,
    contextBinding: args.contextBinding ?? defaultContextBinding(configSymbol(config)),
    createdBy: attribution(options),
  }

  // One parse builds the fully-typed, discriminated window — no casts, and any
  // shape mistake above surfaces here rather than as corrupt state.
  const parsed = financialWindowSchema.safeParse(candidate)
  if (!parsed.success) {
    return fail(
      workspace,
      workspaceError('INVALID_CONFIG', `Could not build a "${args.type}" window.`, {
        issues: issuesFrom(parsed.error.issues),
      }),
    )
  }

  const window = parsed.data
  const titleError = titleRefusal(window)
  if (titleError) return fail(workspace, titleError)

  const next = commit(workspace, [...workspace.windows, window], options, id)
  const resolved = resolveWindowContext(window, next)
  return ok(next, `Created ${describeWindow(window, resolved)} (${id}).`, [id])
}

function outOfRange(position: WindowPosition): WorkspaceError {
  return workspaceError(
    'GEOMETRY_OUT_OF_RANGE',
    `x=${position.x} w=${position.w} does not fit the 12-column grid.`,
  )
}

/* ------------------------------------------------------------ removeWindow */

export function removeWindow(
  workspace: Workspace,
  args: RemoveWindowArgs,
  options?: ReducerOptions,
): ToolOutcome {
  const window = findWindow(workspace, args.windowId)
  if (!window) return fail(workspace, notFound(args.windowId))

  const resolved = resolveWindowContext(window, workspace)
  const remaining = workspace.windows.filter((w) => w.id !== args.windowId)
  return ok(
    commit(workspace, remaining, options),
    `Removed ${describeWindow(window, resolved)} (${args.windowId}).`,
    [args.windowId],
  )
}

/* --------------------------------------------------------- configureWindow */

export function configureWindow(
  workspace: Workspace,
  args: ConfigureWindowArgs,
  options?: ReducerOptions,
): ToolOutcome {
  const window = findWindow(workspace, args.windowId)
  if (!window) return fail(workspace, notFound(args.windowId))

  const patchResult = parseConfigPatch(window.type, args.config)
  if (!patchResult.ok) {
    return fail(
      workspace,
      workspaceError(
        'INVALID_CONFIG',
        `Those keys are not valid for a "${window.type}" window.`,
        { windowId: args.windowId, issues: patchResult.issues },
      ),
    )
  }
  const listedPatch = resolveConfigSymbol(workspace, patchResult.config)
  if (!listedPatch.ok) return fail(workspace, listedPatch.error)
  const patch = listedPatch.config

  const candidate = {
    ...window,
    config: { ...window.config, ...patch },
    contextBinding: bindingAfterConfigure(window.contextBinding, patch),
  }

  const parsed = financialWindowSchema.safeParse(candidate)
  if (!parsed.success) {
    return fail(
      workspace,
      workspaceError('INVALID_CONFIG', `Config is not valid for a "${window.type}" window.`, {
        windowId: args.windowId,
        issues: issuesFrom(parsed.error.issues),
      }),
    )
  }

  const updated = parsed.data
  // A title true when it was written must not survive the change that makes it
  // false: "BTC Funding" is honest until this call moves the window to ETH or
  // to open-interest mode.
  const titleError = titleRefusal(updated, args.windowId)
  if (titleError) return fail(workspace, titleError)

  const next = commit(
    workspace,
    workspace.windows.map((w) => (w.id === args.windowId ? updated : w)),
    options,
  )
  const resolved = resolveWindowContext(updated, next)
  return ok(next, `Configured ${describeWindow(updated, resolved)} (${args.windowId}).`, [
    args.windowId,
  ])
}

/**
 * Naming a symbol in `configure_window` pins the window to it.
 *
 * Without this, configuring the symbol of a window bound to 'workspace' would be
 * silently ignored — `resolveWindowContext` reads the binding first — and the
 * agent would see a successful call with no visible effect, then try again. An
 * explicit pin is also what the user meant: "put ETH on that chart" is a
 * statement about that chart, not about the desk. Release it with
 * set_window_context_binding({symbol:'workspace'}).
 */
function bindingAfterConfigure(
  binding: WindowContextBinding,
  patch: Record<string, unknown>,
): WindowContextBinding {
  const next: WindowContextBinding = { ...binding }
  const symbol = patch['symbol']
  if (isSymbol(symbol)) next.symbol = symbol
  const timeframe = patch['timeframe']
  if (isTimeframe(timeframe) && binding.timeframe === 'workspace') next.timeframe = timeframe
  return next
}

/* -------------------------------------------------------------- moveWindow */

export function moveWindow(
  workspace: Workspace,
  args: MoveWindowArgs,
  options?: ReducerOptions,
): ToolOutcome {
  const window = findWindow(workspace, args.windowId)
  if (!window) return fail(workspace, notFound(args.windowId))

  const current = positionOf(window)
  const position = { ...current, x: args.x, y: args.y }
  const validated = windowPositionSchema.safeParse(position)
  if (!validated.success || !fitsGrid(position)) {
    return fail(workspace, { ...outOfRange(position), windowId: args.windowId })
  }

  const next = commit(
    workspace,
    workspace.windows.map((w) => (w.id === args.windowId ? { ...w, position } : w)),
    options,
    args.windowId,
  )
  const moved = findWindow(next, args.windowId)
  const landed = moved?.position ?? position

  const stayed = noMovement(current, landed)
  if (stayed !== undefined) {
    return noop(workspace, options, args.windowId, {
      plain:
        args.x === current.x && args.y === current.y
          ? `${plainName(window)} is already at column ${current.x}, row ${current.y}.`
          : `${plainName(window)} did not move — the desk compacts upward, so it settled back ` +
            `at column ${current.x}, row ${current.y}.`,
      forAgent: stayed(args),
    })
  }

  return ok(next, `Moved ${args.windowId} to column ${landed.x}, row ${landed.y}.`, [
    args.windowId,
  ])
}

/**
 * The no-op refusal, and why it is a refusal.
 *
 * A move or resize that changed nothing used to come back `ok`, with a summary
 * describing the change — which is the second half of KNOWN-ISSUES 1: asked to
 * make the chart bigger, the agent called a tool, was told the call succeeded,
 * and told the user it had enlarged the chart. It had not. The reducer is the
 * only party that knows nothing happened, so the reducer is where it has to be
 * said.
 *
 * No dedicated error code: `errors.ts` is a closed set and adding to it is a
 * protocol change the agent's prompt would have to document — `titleRefusal`
 * settled that question the same way. INVALID_ARGUMENTS is honest here: the
 * arguments name geometry the window already has.
 */
function noopRefusal(message: string): WorkspaceError {
  return workspaceError('INVALID_ARGUMENTS', message)
}

/**
 * A call that changed nothing, answered in the words its caller can read.
 *
 * The refusal exists so the AGENT cannot narrate a change that did not happen.
 * A human does not narrate. react-grid-layout fires `onResizeStop` on a
 * grab-and-release that changed no size, and a drag the upward compaction undoes
 * comes back through `moveWindow` the same way, so taking hold of a window
 * corner and letting go put copy addressed to a language model — "do not report
 * a resize" — in front of the person who did it (cross-track note N1).
 *
 * Origin is the thing that separates the three cases:
 *
 *   **user** — silent. `ok`, workspace unchanged, and NO window ids: a success
 *   draws nothing (App.tsx, "SUCCESS IS SILENT") and an empty id list means the
 *   window does not flash either. Nothing happened, so nothing is said and
 *   nothing blinks. The user watched it not move.
 *
 *   **command** — refused, in `plain`. A TYPED command that changes nothing has
 *   to say so or the palette reads as broken; but it is a person reading it, so
 *   it gets the sentence a person would write and never the model's.
 *
 *   **agent, or a caller that did not say** — `forAgent`, unchanged. This is
 *   the strict reading, and it must not soften.
 */
function noop(
  workspace: Workspace,
  options: ReducerOptions | undefined,
  windowId: string,
  words: { plain: string; forAgent: WorkspaceError },
): ToolOutcome {
  if (options?.createdBy === 'user') return ok(workspace, words.plain)
  if (options?.createdBy === 'command') {
    return fail(workspace, { ...noopRefusal(words.plain), windowId })
  }
  return fail(workspace, { ...words.forAgent, windowId })
}

/** What to call a window when a PERSON is being told about it. The agent gets
 *  ids because it acts on them; a user gets the words in the header. */
function plainName(window: FinancialWindow): string {
  return window.title ?? WINDOW_TYPE_LABELS[window.type]
}

/**
 * Did the window end where it started?
 *
 * Compares the position it SETTLED at, not the one that was asked for. Vertical
 * compaction is part of the move: a window dropped three rows lower on a desk
 * with nothing to hold it there floats straight back, and reporting that as a
 * move is the same lie in a different place.
 */
function noMovement(
  before: WindowPosition,
  after: WindowPosition,
): ((args: MoveWindowArgs) => WorkspaceError) | undefined {
  if (after.x !== before.x || after.y !== before.y) return undefined
  return (args) =>
    noopRefusal(
      args.x === before.x && args.y === before.y
        ? `${args.windowId} is already at column ${before.x}, row ${before.y}. Nothing moved — ` +
            'do not report a move.'
        : `${args.windowId} did not move: the desk compacts upward, so a window put at column ` +
            `${args.x}, row ${args.y} settled back at column ${before.x}, row ${before.y}. ` +
            'Nothing changed — do not report a move. Try another column, or restructure the ' +
            'desk with tile_workspace or arrange_workspace.',
    )
}

/* ------------------------------------------------------------ resizeWindow */

export function resizeWindow(
  workspace: Workspace,
  args: ResizeWindowArgs,
  options?: ReducerOptions,
): ToolOutcome {
  const window = findWindow(workspace, args.windowId)
  if (!window) return fail(workspace, notFound(args.windowId))

  const current = positionOf(window)
  const requested = { ...current, w: args.w, h: args.h }
  // Clamped up rather than rejected: "make it a bit smaller" should shrink the
  // window to its floor, not fail the turn and make the agent guess a number.
  const position = enforceMinimumSize(window.type, requested)
  if (!fitsGrid(position)) {
    return fail(workspace, { ...outOfRange(position), windowId: args.windowId })
  }

  // Clamped to the floor it was already standing on: the call is a no-op, and
  // saying so is the whole point of the refusal below.
  const clampedToFloor = position.w !== requested.w || position.h !== requested.h
  if (position.w === current.w && position.h === current.h) {
    const min = MIN_WINDOW_SIZE[window.type]
    const kind = WINDOW_TYPE_LABELS[window.type].toLowerCase()
    return noop(workspace, options, args.windowId, {
      plain: clampedToFloor
        ? `${plainName(window)} is already as small as a ${kind} window goes (${min.w}×${min.h}).`
        : `${plainName(window)} is already ${current.w}×${current.h}.`,
      forAgent: noopRefusal(
        clampedToFloor
          ? `${args.windowId} is already at the minimum size for a ${window.type} window ` +
              `(${min.w}x${min.h}); ${requested.w}x${requested.h} was raised back to the size ` +
              'it already had, so nothing changed. Do not report a resize.'
          : `${args.windowId} is already ${current.w}x${current.h}. Nothing changed — do not ` +
              'report a resize. Name a different size, or take the space from the window ' +
              'beside it with resize_seam.',
      ),
    })
  }

  const next = commit(
    workspace,
    workspace.windows.map((w) => (w.id === args.windowId ? { ...w, position } : w)),
    options,
    args.windowId,
  )
  const suffix = clampedToFloor ? ' (raised to the minimum size for this window type)' : ''
  return ok(next, `Resized ${args.windowId} to ${position.w}x${position.h}${suffix}.`, [
    args.windowId,
  ])
}

/* ----------------------------------------------------- setWorkspaceContext */

export function setWorkspaceContext(
  workspace: Workspace,
  args: SetWorkspaceContextArgs,
  options?: ReducerOptions,
): ToolOutcome {
  // No window is touched: windows bound to 'workspace' read through to this
  // object, so one field change moves the whole desk. That indirection is the
  // entire context-binding design.
  //
  // No title check here, and that is a property rather than an omission: a
  // FOLLOWING window may not name an asset in the first place (rule 2 in
  // findTitleConflict), and a PINNED one does not read this object. Moving the
  // desk therefore cannot falsify a header that was admitted — which is the
  // whole reason rule 2 is worth its strictness.
  let symbol = args.symbol
  if (symbol !== undefined) {
    const listed = resolveListed(workspace, symbol)
    if (!listed.ok) return fail(workspace, listed.error)
    symbol = listed.symbol
  }

  const merged = {
    ...workspace.context,
    ...(symbol !== undefined ? { symbol } : {}),
    ...(args.venue !== undefined ? { venue: args.venue } : {}),
    ...(args.timeframe !== undefined ? { timeframe: args.timeframe } : {}),
  }

  const parsed = workspaceContextSchema.safeParse(merged)
  if (!parsed.success) {
    return fail(
      workspace,
      workspaceError('INVALID_ARGUMENTS', 'Invalid workspace context.', {
        issues: issuesFrom(parsed.error.issues),
      }),
    )
  }

  const next: Workspace = { ...workspace, context: parsed.data, updatedAt: nowIso(options) }
  const followers = next.windows.filter((w) => w.contextBinding.symbol === 'workspace').length
  const changes = describeContextChange({ ...args, ...(symbol !== undefined ? { symbol } : {}) })
  return ok(next, `${changes} ${followers} window(s) follow the workspace symbol.`)
}

function describeContextChange(args: SetWorkspaceContextArgs): string {
  const parts: string[] = []
  if (args.symbol !== undefined) parts.push(`symbol ${args.symbol}`)
  if (args.timeframe !== undefined) parts.push(`timeframe ${args.timeframe}`)
  if (args.venue !== undefined) parts.push(`venue ${args.venue}`)
  return `Workspace context set to ${parts.join(', ')}.`
}

/* ------------------------------------------------ setWindowContextBinding */

export function setWindowContextBinding(
  workspace: Workspace,
  args: SetWindowContextBindingArgs,
  options?: ReducerOptions,
): ToolOutcome {
  const window = findWindow(workspace, args.windowId)
  if (!window) return fail(workspace, notFound(args.windowId))

  let pin = args.symbol
  if (pin !== undefined && pin !== 'workspace') {
    const listed = resolveListed(workspace, pin)
    if (!listed.ok) return fail(workspace, { ...listed.error, windowId: args.windowId })
    pin = listed.symbol
  }

  const binding: WindowContextBinding = {
    symbol: pin ?? window.contextBinding.symbol,
    ...(args.timeframe !== undefined
      ? { timeframe: args.timeframe }
      : window.contextBinding.timeframe !== undefined
        ? { timeframe: window.contextBinding.timeframe }
        : {}),
  }

  // The path the register called out by name: releasing a pinned window back to
  // the desk, or re-pinning it elsewhere, is exactly what turns a true header
  // into a false one — and it is one click in the window header (d503f6b).
  const rebound: FinancialWindow = { ...window, contextBinding: binding }
  const titleError = titleRefusal(rebound, args.windowId)
  if (titleError) return fail(workspace, titleError)

  const updated = workspace.windows.map((w) => (w.id === args.windowId ? rebound : w))
  const next: Workspace = { ...workspace, windows: updated, updatedAt: nowIso(options) }

  const symbolNote =
    binding.symbol === 'workspace'
      ? 'follows the workspace symbol'
      : `is pinned to ${binding.symbol}`
  return ok(next, `${args.windowId} ${symbolNote}.`, [args.windowId])
}

/* ----------------------------------------------------------- compareSymbol */

/**
 * A comparison, as one atomic action.
 *
 * The defect this exists to make impossible: `create_window({config: {symbol:
 * 'ETH'}})` pins the newcomer and nothing pins the incumbent, so the desk ends
 * with a pinned newcomer beside an unpinned incumbent. That desk LOOKS right —
 * the correct symbols are on screen — and answers "keep BTC fixed and switch
 * the rest to SOL" two opposite ways depending on how "the rest" is read. It
 * was a live coin flip before the system prompt was taught to pin both sides,
 * and prompt guidance is advice the model may skip. Here it is a postcondition:
 *
 *     after compare_symbol, no window follows the workspace except positions.
 *
 * It is NOT a heuristic. Nothing infers that a comparison is happening — the
 * caller says so by choosing this tool, which is the difference between this
 * and having the reducer auto-pin behind `create_window`.
 *
 * Positions windows keep following, deliberately: `positions` config carries no
 * symbol (see SYMBOL_SCOPED_WINDOW_TYPES), so pinning one would narrow the
 * trader's own book to a single asset that nobody asked to narrow it to.
 *
 * The workspace symbol is left alone. The incumbent side is now pinned to it
 * explicitly, so it no longer matters what it says — which is what makes the
 * next turn unambiguous.
 */
export function compareSymbol(
  workspace: Workspace,
  args: CompareSymbolArgs,
  options?: ReducerOptions,
): ToolOutcome {
  const incumbent = workspace.context.symbol

  const listed = resolveListed(workspace, args.symbol)
  if (!listed.ok) return fail(workspace, { ...listed.error, tool: 'compare_symbol' })
  args = { ...args, symbol: listed.symbol }

  if (args.symbol === incumbent) {
    return fail(
      workspace,
      workspaceError(
        'INVALID_ARGUMENTS',
        `The desk is already on ${incumbent}, so there is nothing to compare it ` +
          `against. Name the other asset, or use set_workspace_context to move the ` +
          `whole desk to ${args.symbol}.`,
        { tool: 'compare_symbol' },
      ),
    )
  }

  if (new Set(args.types).size !== args.types.length) {
    return fail(
      workspace,
      workspaceError(
        'INVALID_ARGUMENTS',
        `types lists the same window type twice: ${args.types.join(', ')}.`,
        { tool: 'compare_symbol' },
      ),
    )
  }

  // Checked up front, not discovered halfway: a comparison that created two of
  // three windows and then stopped would leave exactly the lopsided desk this
  // tool exists to prevent. A rejected call changes nothing.
  if (workspace.windows.length + args.types.length > MAX_WINDOWS) {
    return fail(
      workspace,
      workspaceError(
        'WINDOW_LIMIT_REACHED',
        `The desk holds ${workspace.windows.length} of ${MAX_WINDOWS} windows and ` +
          `this would add ${args.types.length}. Remove some first, or compare fewer ` +
          `window types.`,
      ),
    )
  }

  // Pinning only ever WIDENS what a header may claim — a following window's
  // title names no asset, so binding it to the incumbent cannot make it false.
  // The windows this creates go through createWindow, which checks their
  // titles; there is nothing left here for a title check to catch.
  const pinnedIds: string[] = []
  const withIncumbentPinned = workspace.windows.map((window) => {
    if (window.contextBinding.symbol !== 'workspace') return window
    if (!isSymbolScopedWindowType(window.type)) return window
    pinnedIds.push(window.id)
    return { ...window, contextBinding: { ...window.contextBinding, symbol: incumbent } }
  })

  // createWindow does the rest: config validation, the slot, the id, and the
  // implicit pin that naming `symbol` already carries. Threading its output
  // means there is still exactly one way a window comes into existence.
  let next: Workspace = { ...workspace, windows: withIncumbentPinned }
  const createdIds: string[] = []
  for (const type of args.types) {
    const config =
      type === 'chart' && args.timeframe !== undefined
        ? { symbol: args.symbol, timeframe: args.timeframe }
        : { symbol: args.symbol }
    const outcome = createWindow(next, { type, config }, options)
    if (!outcome.result.ok) {
      // Return the ORIGINAL workspace, not the half-built one.
      const { ok: _discarded, ...error } = outcome.result
      return fail(workspace, error)
    }
    next = outcome.workspace
    createdIds.push(...outcome.result.windowIds)
  }

  return ok(
    next,
    `Pinned ${pinnedIds.length} window(s) to ${incumbent} and added ` +
      `${createdIds.length} ${args.symbol} window(s) (${createdIds.join(', ')}). ` +
      `Both sides now hold their own symbol; the workspace symbol is still ${incumbent}.`,
    [...pinnedIds, ...createdIds],
  )
}

/* --------------------------------------------------------- renameWorkspace */

export function renameWorkspace(
  workspace: Workspace,
  args: RenameWorkspaceArgs,
  options?: ReducerOptions,
): ToolOutcome {
  return ok(
    { ...workspace, name: args.name, updatedAt: nowIso(options) },
    `Workspace renamed to "${args.name}".`,
  )
}

/* -------------------------------------------------------- arrangeWorkspace */

export function arrangeWorkspace(
  workspace: Workspace,
  args: ArrangeWorkspaceArgs,
  options?: ReducerOptions,
): ToolOutcome {
  if (args.primaryWindowId !== undefined && !findWindow(workspace, args.primaryWindowId)) {
    return fail(workspace, notFound(args.primaryWindowId))
  }

  const windows = generateLayout(workspace.windows, {
    primaryWindowId: args.primaryWindowId,
    importance: args.importance,
  })

  const next: Workspace = { ...workspace, windows, updatedAt: nowIso(options) }
  const primaryNote =
    args.primaryWindowId !== undefined ? ` with ${args.primaryWindowId} as the primary window` : ''
  return ok(next, `Rearranged ${windows.length} window(s)${primaryNote}.`, windows.map((w) => w.id))
}

/* ------------------------------------------------------------ tileWorkspace */

export interface TileWorkspaceArgs {
  template: LayoutTemplate
}

/**
 * Retile the whole desk into a named template — the manual counterpart to
 * `arrange_workspace`, and the action behind the layout picker.
 *
 * It is a separate entry point rather than an argument to `arrangeWorkspace`
 * because the two answer different questions. Arrange asks the LAYOUT ENGINE
 * what this desk should look like, given what the agent said matters. This
 * asks the PERSON, who is looking at the screen and has decided. Neither one
 * computes geometry outside `layout.ts`.
 *
 * The summary states the desk's height, because a tiling that does not fit —
 * twelve charts cannot share one screen at a six-row minimum — is a real
 * outcome and the one the caller most needs to hear about.
 */
export function tileWorkspace(
  workspace: Workspace,
  args: TileWorkspaceArgs,
  options?: ReducerOptions,
): ToolOutcome {
  if (!isLayoutTemplate(args.template)) {
    return fail(
      workspace,
      workspaceError('INVALID_ARGUMENTS', `Unknown layout template "${String(args.template)}".`),
    )
  }

  const windows = tileLayout(workspace.windows, args.template)
  const next: Workspace = { ...workspace, windows, updatedAt: nowIso(options) }

  const rows = deskRows(windows)
  const overflow =
    rows > GRID_VIEWPORT_ROWS ? ` The desk needs ${rows} rows, so it scrolls.` : ''
  return ok(
    next,
    `Tiled ${windows.length} window(s) as ${LAYOUT_TEMPLATE_LABELS[args.template]}.${overflow}`,
    windows.map((w) => w.id),
  )
}

/* ------------------------------------------------------------- swapWindows */

export interface SwapWindowsArgs {
  windowId: string
  withWindowId: string
}

/**
 * Exchange two windows' slots.
 *
 * This is the move gesture: a window dropped on another one takes its
 * place and gives up its own, so the desk after the move is the desk before it
 * with two things in different seats. Nothing moves that was not asked to move,
 * and a tiling stays a tiling — which a free drop cannot promise.
 *
 * Each window takes the OTHER's rectangle, not its own size to a new place.
 * That is what keeps the layout intact, and it is why a swap can be refused:
 * a chart cannot stand in a slot narrower than a chart.
 */
export function swapWindows(
  workspace: Workspace,
  args: SwapWindowsArgs,
  options?: ReducerOptions,
): ToolOutcome {
  const first = findWindow(workspace, args.windowId)
  if (!first) return fail(workspace, notFound(args.windowId))
  const second = findWindow(workspace, args.withWindowId)
  if (!second) return fail(workspace, notFound(args.withWindowId))

  if (first.id === second.id) {
    return fail(
      workspace,
      workspaceError('INVALID_ARGUMENTS', 'A window cannot be swapped with itself.', {
        windowId: first.id,
      }),
    )
  }

  for (const [window, slot] of [
    [first, second.position],
    [second, first.position],
  ] as const) {
    if (!meetsMinimumSize(window.type, slot)) {
      const min = MIN_WINDOW_SIZE[window.type]
      return fail(
        workspace,
        workspaceError(
          'GEOMETRY_OUT_OF_RANGE',
          `A "${window.type}" window needs at least ${min.w}x${min.h}; that slot is ${slot.w}x${slot.h}.`,
          { windowId: window.id },
        ),
      )
    }
  }

  const windows = workspace.windows.map((window) => {
    if (window.id === first.id) return { ...window, position: second.position }
    if (window.id === second.id) return { ...window, position: first.position }
    return window
  })

  const next: Workspace = { ...workspace, windows, updatedAt: nowIso(options) }
  return ok(next, `Swapped ${first.id} and ${second.id}.`, [first.id, second.id])
}

/* ------------------------------------------------------ insertWindowBeside */

export interface InsertWindowBesideArgs {
  windowId: string
  /** The window being cut in half to make room. */
  besideWindowId: string
  /** Which of its walls the arriving window lands against. */
  side: SplitSide
}

/**
 * Put a window BETWEEN two others by splitting the slot of one of them.
 *
 * The other half of the move gesture. A swap needs a seat to be free before
 * anything can sit in it, so a desk of six windows can be reordered and never
 * regrouped — there is no way to say "this belongs here, next to that". This
 * is that way: the window being dropped on gives up half its slot along the
 * wall the drop landed on, and the arriving window takes it.
 *
 * Exactly one window pays, and it is the one under the cursor. Splitting the
 * gutter — half from the window on each side — would be fairer and would make
 * the cost of a drop depend on a neighbour the user never pointed at.
 *
 * Refused rather than squeezed when either half is too small to render what
 * stands in it, which is the same rule a swap is refused under: the gesture is
 * only offered where it can actually happen.
 *
 * The slot the arriving window leaves behind closes the way a closed window's
 * does — upward compaction, in `commit`.
 */
export function insertWindowBeside(
  workspace: Workspace,
  args: InsertWindowBesideArgs,
  options?: ReducerOptions,
): ToolOutcome {
  const moving = findWindow(workspace, args.windowId)
  if (!moving) return fail(workspace, notFound(args.windowId))
  const host = findWindow(workspace, args.besideWindowId)
  if (!host) return fail(workspace, notFound(args.besideWindowId))

  if (moving.id === host.id) {
    return fail(
      workspace,
      workspaceError('INVALID_ARGUMENTS', 'A window cannot be inserted beside itself.', {
        windowId: moving.id,
      }),
    )
  }

  const halves = splitSlot(host.position, args.side)
  if (!halves) {
    return fail(
      workspace,
      workspaceError(
        'GEOMETRY_OUT_OF_RANGE',
        `"${host.id}" is one cell thick across its ${args.side} wall; there is no room to split.`,
        { windowId: host.id },
      ),
    )
  }

  const [near, far] = halves
  for (const [window, slot] of [
    [moving, near],
    [host, far],
  ] as const) {
    if (!meetsMinimumSize(window.type, slot)) {
      const min = MIN_WINDOW_SIZE[window.type]
      return fail(
        workspace,
        workspaceError(
          'GEOMETRY_OUT_OF_RANGE',
          `A "${window.type}" window needs at least ${min.w}x${min.h}; half of that slot is ${slot.w}x${slot.h}.`,
          { windowId: window.id },
        ),
      )
    }
  }

  const next = commit(
    workspace,
    workspace.windows.map((window) => {
      if (window.id === moving.id) return { ...window, position: near }
      if (window.id === host.id) return { ...window, position: far }
      return window
    }),
    options,
    moving.id,
  )
  return ok(next, `Inserted ${moving.id} against the ${args.side} of ${host.id}.`, [
    moving.id,
    host.id,
  ])
}

/* -------------------------------------------------------------- resizeSeam */

/** Which wall to move, and where to. The seam is named by its geometry rather
 *  than by an id, because it has no identity of its own — it is whatever the
 *  windows currently make it. */
export interface ResizeSeamArgs {
  axis: Seam['axis']
  /** Where the wall stands right now. */
  at: number
  from: number
  to: number
  /** Where it should stand. Clamped to what the minimum sizes allow. */
  target: number
}

/**
 * Move the boundary between two groups of windows.
 *
 * The whole point is that this is ONE action rather than several resizes: the
 * low side grows by exactly what the high side gives up, so a desk that filled
 * the screen before the drag fills it after. There is no intermediate state
 * where the two sides disagree, and nothing to compact afterwards.
 *
 * The seam is looked up again from the current windows on every call — a live
 * drag applies a step at a time, and by the second step the wall has moved.
 */
export function resizeSeam(
  workspace: Workspace,
  args: ResizeSeamArgs,
  options?: ReducerOptions,
): ToolOutcome {
  const seam = findSeams(workspace.windows).find(
    (candidate) =>
      candidate.axis === args.axis &&
      candidate.at === args.at &&
      candidate.from === args.from &&
      candidate.to === args.to,
  )

  if (!seam) {
    return fail(
      workspace,
      workspaceError(
        'INVALID_ARGUMENTS',
        `No ${args.axis} boundary at ${args.at} between ${args.from} and ${args.to}.`,
      ),
    )
  }

  const windows = moveSeam(workspace.windows, seam, args.target)
  const next: Workspace = { ...workspace, windows, updatedAt: nowIso(options) }
  const moved = [...seam.lowIds, ...seam.highIds]
  const landed = Math.min(Math.max(Math.round(args.target), seam.min), seam.max)

  return ok(
    next,
    `Moved the boundary from ${seam.at} to ${landed}, resizing ${moved.length} window(s).`,
    moved,
  )
}

/* ------------------------------------------------------------ listSymbols */

/** Markets named in one answer. Enough for the model to recognise what it was
 *  after, short enough that the tool result is a sentence rather than a page. */
const SYMBOLS_IN_ANSWER = 24

/**
 * The universe, as an answer rather than as a schema.
 *
 * A READ, like `get_workspace_state`: it returns the workspace untouched and
 * says what it found in `summary`, which is the field the model reads. No new
 * result shape, no new field on `ToolSuccess` for one tool — a list of tickers
 * is a sentence, and the model does not need it parsed.
 *
 * The "not available" branch is the honest cold-start answer and matters more
 * than it looks: the listing gate is OPEN while the universe is null, so the
 * model must not be told "no markets are listed" when what happened is that we
 * could not reach the venue. It is told to use what it can already see.
 */
export function listSymbolsResult(
  workspace: Workspace,
  args: ListSymbolsArgs,
): ToolOutcome {
  const venue = workspace.context.venue
  const universe = symbolUniverse()
  if (universe === null) {
    return {
      workspace,
      result: {
        ok: true,
        summary:
          `The ${venue} market list could not be fetched, so there is nothing to search. ` +
          `Markets already on the desk still work; ${workspace.context.symbol} is the desk symbol.`,
        windowIds: [],
      },
    }
  }

  const query = args.query?.trim() ?? ''
  const found =
    query === ''
      ? commonSymbols(SYMBOLS_IN_ANSWER)
      : searchSymbols(query, SYMBOLS_IN_ANSWER)

  if (found.length === 0) {
    return {
      workspace,
      result: {
        ok: true,
        summary:
          `${venue} lists no market matching "${query}". ` +
          `${universe.length} market(s) are listed; try a shorter query.`,
        windowIds: [],
      },
    }
  }

  const shown = found.join(', ')
  const head =
    query === ''
      ? `The ${found.length} busiest of ${universe.length} market(s) on ${venue}`
      : `${found.length} of ${universe.length} market(s) on ${venue} match "${query}"`
  return {
    workspace,
    result: {
      ok: true,
      summary: `${head}: ${shown}. Spelling is exact — use these strings verbatim.`,
      windowIds: [],
    },
  }
}

/* -------------------------------------------------------------- dispatcher */

/**
 * The single entry point for a model-issued tool call.
 *
 * Arguments are validated against the tool's zod schema before any action runs,
 * so a malformed call cannot reach the state at all. `get_workspace_state` is
 * not handled here — it is a read, and lives in agent-state.ts; the agent loop
 * answers it without touching the reducer.
 */
export function applyToolCall(
  workspace: Workspace,
  call: ToolCall,
  options?: ReducerOptions,
): ToolOutcome {
  if (!isToolName(call.name)) {
    return fail(
      workspace,
      workspaceError('UNKNOWN_TOOL', `No tool named "${String(call.name)}".`, {
        tool: String(call.name),
      }),
    )
  }

  const name: ToolName = call.name
  const input = call.input ?? {}
  /* The origin comes from the CALLER, and defaults to the agent.
   *
   * It used to be hardcoded 'agent' here, which made a palette command an agent
   * action as far as the reducer and `createdBy` were concerned: a Ctrl+K that
   * changed nothing answered a person with copy written for a model, and a
   * window added by hand was recorded as the agent's. The default preserves the
   * old behaviour for every existing caller — the agent loop passes no options
   * — while letting the command layer say `createdBy: 'command'`.
   *
   * This is not a second dispatch path: it is the SAME switch below, told who
   * turned the key. See `ReducerOrigin`. */
  const agentOptions: ReducerOptions = { ...options, createdBy: options?.createdBy ?? 'agent' }

  switch (name) {
    case 'get_workspace_state': {
      const parsed = TOOL_ARG_SCHEMAS.get_workspace_state.safeParse(input)
      if (!parsed.success) return fail(workspace, argsError(name, parsed.error.issues))
      return {
        workspace,
        result: {
          ok: true,
          summary: `${workspace.windows.length} window(s) on "${workspace.name}".`,
          windowIds: workspace.windows.map((w) => w.id),
          state: getAgentWorkspaceState(workspace),
        },
      }
    }
    case 'list_symbols': {
      const parsed = TOOL_ARG_SCHEMAS.list_symbols.safeParse(input)
      if (!parsed.success) return fail(workspace, argsError(name, parsed.error.issues))
      return listSymbolsResult(workspace, parsed.data)
    }
    case 'create_window': {
      const parsed = TOOL_ARG_SCHEMAS.create_window.safeParse(input)
      if (!parsed.success) return fail(workspace, argsError(name, parsed.error.issues))
      return createWindow(workspace, parsed.data, agentOptions)
    }
    case 'remove_window': {
      const parsed = TOOL_ARG_SCHEMAS.remove_window.safeParse(input)
      if (!parsed.success) return fail(workspace, argsError(name, parsed.error.issues))
      return removeWindow(workspace, parsed.data, agentOptions)
    }
    case 'configure_window': {
      const parsed = TOOL_ARG_SCHEMAS.configure_window.safeParse(input)
      if (!parsed.success) return fail(workspace, argsError(name, parsed.error.issues))
      return configureWindow(workspace, parsed.data, agentOptions)
    }
    case 'move_window': {
      const parsed = TOOL_ARG_SCHEMAS.move_window.safeParse(input)
      if (!parsed.success) return fail(workspace, argsError(name, parsed.error.issues))
      return moveWindow(workspace, parsed.data, agentOptions)
    }
    case 'resize_window': {
      const parsed = TOOL_ARG_SCHEMAS.resize_window.safeParse(input)
      if (!parsed.success) return fail(workspace, argsError(name, parsed.error.issues))
      return resizeWindow(workspace, parsed.data, agentOptions)
    }
    case 'set_workspace_context': {
      const parsed = TOOL_ARG_SCHEMAS.set_workspace_context.safeParse(input)
      if (!parsed.success) return fail(workspace, argsError(name, parsed.error.issues))
      return setWorkspaceContext(workspace, parsed.data, agentOptions)
    }
    case 'set_window_context_binding': {
      const parsed = TOOL_ARG_SCHEMAS.set_window_context_binding.safeParse(input)
      if (!parsed.success) return fail(workspace, argsError(name, parsed.error.issues))
      return setWindowContextBinding(workspace, parsed.data, agentOptions)
    }
    case 'compare_symbol': {
      const parsed = TOOL_ARG_SCHEMAS.compare_symbol.safeParse(input)
      if (!parsed.success) return fail(workspace, argsError(name, parsed.error.issues))
      return compareSymbol(workspace, parsed.data, agentOptions)
    }
    case 'rename_workspace': {
      const parsed = TOOL_ARG_SCHEMAS.rename_workspace.safeParse(input)
      if (!parsed.success) return fail(workspace, argsError(name, parsed.error.issues))
      return renameWorkspace(workspace, parsed.data, agentOptions)
    }
    case 'arrange_workspace': {
      const parsed = TOOL_ARG_SCHEMAS.arrange_workspace.safeParse(input)
      if (!parsed.success) return fail(workspace, argsError(name, parsed.error.issues))
      return arrangeWorkspace(workspace, parsed.data, agentOptions)
    }
    case 'tile_workspace': {
      const parsed = TOOL_ARG_SCHEMAS.tile_workspace.safeParse(input)
      if (!parsed.success) return fail(workspace, argsError(name, parsed.error.issues))
      return tileWorkspace(workspace, parsed.data, agentOptions)
    }
    case 'resize_seam': {
      const parsed = TOOL_ARG_SCHEMAS.resize_seam.safeParse(input)
      if (!parsed.success) return fail(workspace, argsError(name, parsed.error.issues))
      return resizeSeam(workspace, parsed.data, agentOptions)
    }
  }
}

function argsError(
  tool: ToolName,
  issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[],
): WorkspaceError {
  return workspaceError('INVALID_ARGUMENTS', `Invalid arguments for ${tool}.`, {
    tool,
    issues: issuesFrom(issues),
  })
}

/* -------------------------------------------------------------- factories */

export interface CreateWorkspaceOptions {
  id?: string
  name?: string
  now?: IsoDate
  symbol?: Symbol
}

/** An empty, valid workspace. Ids and timestamps are injectable so tests and
 *  fixtures are deterministic; production callers pass neither. */
export function createWorkspace(options: CreateWorkspaceOptions = {}): Workspace {
  const now = options.now ?? new Date().toISOString()
  return workspaceSchema.parse({
    id: options.id ?? `ws_${now}`,
    name: options.name ?? 'Untitled Workspace',
    context: options.symbol !== undefined ? { symbol: options.symbol } : {},
    windows: [],
    createdAt: now,
    updatedAt: now,
  })
}

export interface ForkWorkspaceOptions {
  id?: string
  name?: string
  now?: IsoDate
}

/**
 * The same desk under a NEW identity: same context, same windows, fresh id and
 * fresh timestamps.
 *
 * This is what "Save desk" means. A save is a snapshot, not an autosave
 * slot — without a new id every save writes over the file the previous one
 * made, and the rail shows one row no matter how many desks you built. Forking
 * at save time is what makes the rail a list of desks rather than a list of
 * one.
 *
 * Ids and timestamps are injectable for the same reason `createWorkspace`
 * makes them injectable: tests and fixtures need determinism.
 */
export function forkWorkspace(
  workspace: Workspace,
  options: ForkWorkspaceOptions = {},
): Workspace {
  const now = options.now ?? new Date().toISOString()
  return workspaceSchema.parse({
    ...workspace,
    id: options.id ?? mintForkId(now, workspace.id),
    name: options.name ?? workspace.name,
    createdAt: now,
    updatedAt: now,
  })
}

/** Ids are minted from the clock, so two forks inside the same millisecond
 *  would mint the SAME id and the second save would overwrite the first — the
 *  one thing forking exists to prevent. The id we just came from is enough to
 *  see that and step past it. */
function mintForkId(now: IsoDate, previous: string): string {
  const base = `ws_${now}`
  if (!previous.startsWith(base)) return base
  const suffix = previous.slice(base.length)
  const n = suffix === '' ? 1 : Number(suffix.slice(1))
  return `${base}_${Number.isFinite(n) ? n + 1 : 2}`
}

/**
 * The starting desk: a chart, the agent panel beside it, market stats along
 * the bottom. Built through the reducer rather than as a literal so the initial
 * workspace obeys the same invariants as everything the agent later does to it.
 */
export function createDefaultWorkspace(options: CreateWorkspaceOptions = {}): Workspace {
  const now = options.now ?? new Date().toISOString()
  const base = createWorkspace({ ...options, now, name: options.name ?? 'FinSpace' })
  const reducerOptions: ReducerOptions = { now, createdBy: 'user' }

  const steps: CreateWindowInput[] = [
    { type: 'chart' },
    { type: 'trades' },
    { type: 'market-stats' },
  ]

  let workspace = steps.reduce<Workspace>(
    (ws, step) => createWindow(ws, step, reducerOptions).workspace,
    base,
  )

  // Chart primary, tape second: the 3-window pattern puts it in the top-right
  // panel, beside the chart it is the execution record for. The agent is not on
  // the desk at all — it owns the rail, and a window duplicating it would
  // cost a quarter of the grid to show what is already permanently on screen.
  workspace = arrangeWorkspace(
    workspace,
    { primaryWindowId: workspace.windows[0]?.id, importance: [workspace.windows[1]?.id ?? ''] },
    reducerOptions,
  ).workspace

  return workspace
}
