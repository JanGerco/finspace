// The grammar — a typed line into a `ToolCall`, or nothing.
//
// This is the fast half of "one input, two speeds". What the user types is run
// through here first; if it parses, the call dispatches with no model in the
// loop, and if it does not, the same text goes to the agent verbatim. The user
// never picks a surface.
//
// Two rules shape everything below.
//
// **Never guess.** A grammar that half-matches and fires the wrong tool is
// worse than one that falls through, because the agent handles the fall-through
// well and nobody can undo a wrong tile. Any unknown word, any repeated
// category, any pairing that is not explicitly listed returns `none`.
//
// **Order-tolerant where it is unambiguous.** Timeframes, venues, window types
// and layout templates are disjoint sets of words, so `chart eth 4h` and `4h
// eth chart` can mean the same thing without inventing a syntax to tell them
// apart.
//
// **Markets are no longer one of those sets, and the grammar is built around
// that.** Three hard-coded tickers became the venue's whole listing,
// and nothing stops a venue listing a perp called OI or TAPE. The
// answer: make symbols require a sigil or a
// POSITION, not widen the alias table. So the closed vocabularies are matched
// first and win outright, a leftover word is a market only if the venue lists
// it, and `$OI` reaches the market whose name a keyword shadows. See
// `docs/design/symbol-universe.md`, section 5.
//
import { TIMEFRAMES, VENUES } from '@shared/primitives'
import type { Symbol, Timeframe, Venue } from '@shared/primitives'
import { knownMarket } from '@shared/symbol-universe'
import {
  describeWindow,
  focusedWindow,
  isSymbolPinned,
  LAYOUT_TEMPLATES,
  resolveWindowContext,
  WINDOW_TYPE_ALIASES,
  WINDOW_TYPE_LABELS,
} from '@shared/workspace'
import type {
  CommandContext,
  FinancialWindow,
  FinancialWindowType,
  LayoutTemplate,
  ToolCall,
} from '@shared/workspace'

/* ----------------------------------------------------------------- result */

export type CommandParse =
  /** Dispatch this. `label` is what the palette shows on the row. */
  | { kind: 'call'; call: ToolCall; label: string }
  /**
   * Recognised, but there is nothing to run it against — `pin` with no focused
   * window, `book 50` while a chart is focused.
   *
   * Deliberately NOT `none`. Handing "pin" to the agent would spend 13 seconds
   * on a turn that cannot succeed either, because the model has no idea which
   * window the user is looking at; saying so immediately is the honest answer.
   */
  | { kind: 'blocked'; message: string }
  /** Not a command. The caller hands the text to the agent unchanged. */
  | { kind: 'none' }

/* ----------------------------------------------------------------- tokens */

type Token =
  | { kind: 'symbol'; value: Symbol }
  | { kind: 'timeframe'; value: Timeframe }
  | { kind: 'venue'; value: Venue }
  | { kind: 'type'; value: FinancialWindowType }
  | { kind: 'template'; value: LayoutTemplate }
  | { kind: 'number'; value: number }
  | { kind: 'unknown'; value: string }

/** Aliases for a template, for the words that are not the template's own name. */
const TEMPLATE_ALIASES: Readonly<Record<string, LayoutTemplate>> = {
  cols: 'columns',
  stacked: 'rows',
  left: 'focus-left',
  top: 'focus-top',
}

/**
 * The sigil that means "this word is a ticker".
 *
 * A market called OI is shadowed by the derivatives alias and a market called
 * TAPE by the trades one, and that is the RIGHT default — far more people type
 * `oi` meaning the funding window than meaning the OI perp. `$oi` is how the
 * other reading is reached. It needs no teaching: `$` in front of a ticker is
 * what a trader already writes, and it is the only escape hatch the grammar
 * has, which is deliberate — one sigil is a rule, two is a syntax.
 */
const SYMBOL_SIGIL = '$'

/**
 * One word into one category.
 *
 * The categories are checked in a fixed order and the FIRST hit wins, and the
 * order is now load-bearing rather than merely convenient. Every CLOSED
 * vocabulary is checked before markets are, so widening the universe can shadow
 * a market name but can never steal a keyword. A leftover word is a market only
 * if the venue is known to list it, so an unrecognised word stays unknown and
 * the line falls through to the agent.
 *
 * `knownMarket` and not `listedSymbol`: on a cold start with no universe, the
 * strict lookup answers null and `hello` stays an unknown word. The permissive
 * gate would answer `hello`, and a grammar that turns any typed word into a
 * market is the opposite of the rule at the top of this file.
 */
export function classify(word: string): Token {
  const lower = word.toLowerCase()

  // The sigil short-circuits everything: a word wearing it is a ticker or it is
  // nothing at all, which is what makes it an escape hatch rather than a hint.
  if (word.startsWith(SYMBOL_SIGIL)) {
    const market = knownMarket(word.slice(SYMBOL_SIGIL.length))
    return market === null ? { kind: 'unknown', value: lower } : { kind: 'symbol', value: market }
  }

  if ((TIMEFRAMES as readonly string[]).includes(lower))
    return { kind: 'timeframe', value: lower as Timeframe }
  if ((VENUES as readonly string[]).includes(lower)) return { kind: 'venue', value: lower as Venue }

  const type = WINDOW_TYPE_ALIASES[lower]
  if (type !== undefined) return { kind: 'type', value: type }

  if ((LAYOUT_TEMPLATES as readonly string[]).includes(lower))
    return { kind: 'template', value: lower as LayoutTemplate }
  const template = TEMPLATE_ALIASES[lower]
  if (template !== undefined) return { kind: 'template', value: template }

  if (/^\d+$/.test(lower)) return { kind: 'number', value: Number(lower) }

  // Last, and only for something the venue actually lists. The lookup is
  // case-insensitive and returns the VENUE spelling, so `kpepe` and `KPEPE`
  // both compile to a call naming `kPEPE`.
  const market = knownMarket(word)
  if (market !== null) return { kind: 'symbol', value: market }

  return { kind: 'unknown', value: lower }
}

/** The one token of `kind`, or undefined. `null` means "more than one", which
 *  is always a refusal — two symbols in one line have no meaning this grammar
 *  is willing to invent. */
function pick<K extends Token['kind']>(
  tokens: readonly Token[],
  kind: K,
): Extract<Token, { kind: K }> | undefined | null {
  const found = tokens.filter((token): token is Extract<Token, { kind: K }> => token.kind === kind)
  if (found.length === 0) return undefined
  if (found.length > 1) return null
  return found[0]!
}

/** True when every token is one of the listed kinds and none repeats. */
function shapedAs(tokens: readonly Token[], kinds: readonly Token['kind'][]): boolean {
  if (!tokens.every((token) => kinds.includes(token.kind))) return false
  return kinds.every((kind) => pick(tokens, kind) !== null)
}

/* ------------------------------------------------------------ per-type num */

/**
 * The one numeric setting each window type has, if it has one.
 *
 * Only these two types answer a bare number, which is what makes `book 50`
 * unambiguous. `chart 50` is not a command and goes to the agent, where "50"
 * might well mean a moving average.
 */
const NUMERIC_CONFIG: Partial<Record<FinancialWindowType, 'depth' | 'limit'>> = {
  orderbook: 'depth',
  trades: 'limit',
}

/* ----------------------------------------------------------------- naming */

function nameOf(window: FinancialWindow, ctx: CommandContext): string {
  return describeWindow(window, resolveWindowContext(window, ctx.workspace))
}

function contextLabel(parts: { symbol?: Symbol; timeframe?: Timeframe; venue?: Venue }): string {
  return [parts.symbol, parts.timeframe, parts.venue].filter(Boolean).join(' ')
}

/** "a chart", "an order book". A refusal the user reads has to be a sentence. */
function withArticle(label: string): string {
  return `${/^[aeiou]/i.test(label) ? 'an' : 'a'} ${label}`
}

/* ------------------------------------------------------------------ parse */

const NEEDS_FOCUS = 'No window is focused — click one first.'

/**
 * A typed line into a call.
 *
 * `ctx` is read for the focused window and for the desk the call lands on. It
 * is never mutated: this is a pure function, and the reducer is still the only
 * thing that changes state.
 */
export function parseCommand(input: string, ctx: CommandContext): CommandParse {
  const words = input.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return { kind: 'none' }

  const verb = words[0]!.toLowerCase()
  const rest = words.slice(1)
  const tokens = rest.map(classify)

  switch (verb) {
    case 'rename':
      return renameFrom(rest)
    case 'compare':
      return compareFrom(tokens, ctx)
    case 'tile':
      return tileFrom(tokens, ctx)
    case 'arrange':
    case 'tidy':
      return rest.length === 0 ? arrange(ctx) : { kind: 'none' }
    case 'pin':
      return pinFrom(tokens, ctx)
    case 'unpin':
    case 'release':
      return rest.length === 0 ? release(ctx) : { kind: 'none' }
    case 'close':
      return rest.length === 0 ? close(ctx) : { kind: 'none' }
    case 'new':
    case 'add':
      return createFrom(tokens)
    default:
      break
  }

  // No verb: the whole line is tokens, and its shape decides.
  return bare(words.map(classify), ctx)
}

function bare(tokens: readonly Token[], ctx: CommandContext): CommandParse {
  if (tokens.some((token) => token.kind === 'unknown')) return { kind: 'none' }

  // A window type and a number: the focused window of that type, reconfigured.
  // `book 50`, `tape 100`.
  if (tokens.length === 2 && shapedAs(tokens, ['type', 'number'])) {
    const type = pick(tokens, 'type')
    const value = pick(tokens, 'number')
    if (type == null || value == null) return { kind: 'none' }
    return configureFrom(type.value, value.value, ctx)
  }

  // A window type, optionally with what it should show: a new window.
  if (tokens.some((token) => token.kind === 'type')) return createFrom(tokens)

  // A template on its own: retile.
  if (tokens.length === 1 && tokens[0]!.kind === 'template') return tileFrom(tokens, ctx)

  // Symbols, timeframes and venues only: move the desk.
  if (shapedAs(tokens, ['symbol', 'timeframe', 'venue'])) {
    const symbol = pick(tokens, 'symbol')
    const timeframe = pick(tokens, 'timeframe')
    const venue = pick(tokens, 'venue')
    if (symbol === null || timeframe === null || venue === null) return { kind: 'none' }

    const input: { symbol?: Symbol; timeframe?: Timeframe; venue?: Venue } = {}
    if (symbol !== undefined) input.symbol = symbol.value
    if (timeframe !== undefined) input.timeframe = timeframe.value
    if (venue !== undefined) input.venue = venue.value

    return {
      kind: 'call',
      call: { name: 'set_workspace_context', input },
      label: `Desk to ${contextLabel(input)}`,
    }
  }

  return { kind: 'none' }
}

function createFrom(tokens: readonly Token[]): CommandParse {
  if (!shapedAs(tokens, ['type', 'symbol', 'timeframe'])) return { kind: 'none' }

  const typeToken = pick(tokens, 'type')
  const symbol = pick(tokens, 'symbol')
  const timeframe = pick(tokens, 'timeframe')
  if (typeToken === undefined || typeToken === null) return { kind: 'none' }
  if (symbol === null || timeframe === null) return { kind: 'none' }

  const type = typeToken.value

  // A timeframe is a chart's setting and nothing else's; putting one on an
  // order book would be a config the reducer refuses, so it is not a command.
  if (timeframe !== undefined && type !== 'chart') return { kind: 'none' }

  const config: { symbol?: Symbol; timeframe?: Timeframe } = {}
  if (symbol !== undefined) config.symbol = symbol.value
  if (timeframe !== undefined) config.timeframe = timeframe.value

  const call: ToolCall = {
    name: 'create_window',
    input: Object.keys(config).length === 0 ? { type } : { type, config },
  }

  // Naming a symbol PINS the new window (see `defaultContextBinding`), which
  // is what the user asked for by naming it — but it has to be said, because a
  // pinned window then ignores every later change to the desk.
  const suffix = symbol === undefined ? '' : ` · ${contextLabel(config)} (pinned)`
  return { kind: 'call', call, label: `New ${WINDOW_TYPE_LABELS[type].toLowerCase()}${suffix}` }
}

function configureFrom(
  type: FinancialWindowType,
  value: number,
  ctx: CommandContext,
): CommandParse {
  const field = NUMERIC_CONFIG[type]
  if (field === undefined) return { kind: 'none' }

  const window = focusedWindow(ctx)
  if (window === null) return { kind: 'blocked', message: NEEDS_FOCUS }
  if (window.type !== type) {
    return {
      kind: 'blocked',
      message: `The focused window is ${withArticle(WINDOW_TYPE_LABELS[window.type].toLowerCase())}, not ${withArticle(WINDOW_TYPE_LABELS[type].toLowerCase())}.`,
    }
  }

  // The value itself is NOT range-checked here. The reducer owns validity —
  // one validator, and a `depth 500` that comes back refused says so in the
  // status line rather than silently going to the agent as prose.
  return {
    kind: 'call',
    call: { name: 'configure_window', input: { windowId: window.id, config: { [field]: value } } },
    label: `${nameOf(window, ctx)} ${field} ${value}`,
  }
}

function tileFrom(tokens: readonly Token[], ctx: CommandContext): CommandParse {
  if (tokens.length === 0) return tile('auto', ctx)
  if (tokens.length !== 1 || tokens[0]!.kind !== 'template') return { kind: 'none' }
  return tile(tokens[0]!.value, ctx)
}

function tile(template: LayoutTemplate, ctx: CommandContext): CommandParse {
  if (ctx.workspace.windows.length === 0) {
    return { kind: 'blocked', message: 'Nothing to tile yet — add a window first.' }
  }
  return {
    kind: 'call',
    call: { name: 'tile_workspace', input: { template } },
    label: `Tile ${template}`,
  }
}

function arrange(ctx: CommandContext): CommandParse {
  if (ctx.workspace.windows.length === 0) {
    return { kind: 'blocked', message: 'Nothing to arrange yet — add a window first.' }
  }
  return { kind: 'call', call: { name: 'arrange_workspace', input: {} }, label: 'Tidy the desk' }
}

function compareFrom(tokens: readonly Token[], ctx: CommandContext): CommandParse {
  if (!shapedAs(tokens, ['symbol', 'timeframe', 'type'])) return { kind: 'none' }

  const symbolToken = pick(tokens, 'symbol')
  const timeframe = pick(tokens, 'timeframe')
  const type = pick(tokens, 'type')
  if (symbolToken === undefined || symbolToken === null) return { kind: 'none' }
  if (timeframe === null || type === null) return { kind: 'none' }

  // `positions` is not symbol-scoped — the tool refuses it, and it is right to:
  // an account book is not one market.
  if (type?.value === 'positions') return { kind: 'none' }

  const symbol = symbolToken.value
  if (symbol === ctx.workspace.context.symbol) {
    return {
      kind: 'blocked',
      message: `${symbol} is already the desk symbol — compare something else against it.`,
    }
  }

  const input: { symbol: Symbol; types?: FinancialWindowType[]; timeframe?: Timeframe } = { symbol }
  if (type !== undefined) input.types = [type.value]
  if (timeframe !== undefined) input.timeframe = timeframe.value

  return { kind: 'call', call: { name: 'compare_symbol', input }, label: `Compare ${symbol}` }
}

function pinFrom(tokens: readonly Token[], ctx: CommandContext): CommandParse {
  const window = focusedWindow(ctx)
  if (window === null) return { kind: 'blocked', message: NEEDS_FOCUS }

  if (tokens.length === 0) {
    // Bare `pin` toggles, which is what the key does — see `focused.pin` in the
    // registry for why one command carries both halves.
    const symbol = isSymbolPinned(window)
      ? 'workspace'
      : resolveWindowContext(window, ctx.workspace).symbol
    return {
      kind: 'call',
      call: { name: 'set_window_context_binding', input: { windowId: window.id, symbol } },
      label: `${symbol === 'workspace' ? 'Release' : 'Pin'} ${nameOf(window, ctx)}`,
    }
  }

  if (tokens.length !== 1 || tokens[0]!.kind !== 'symbol') return { kind: 'none' }
  const symbol = tokens[0]!.value
  return {
    kind: 'call',
    call: { name: 'set_window_context_binding', input: { windowId: window.id, symbol } },
    label: `Pin ${nameOf(window, ctx)} to ${symbol}`,
  }
}

function release(ctx: CommandContext): CommandParse {
  const window = focusedWindow(ctx)
  if (window === null) return { kind: 'blocked', message: NEEDS_FOCUS }
  return {
    kind: 'call',
    call: {
      name: 'set_window_context_binding',
      input: { windowId: window.id, symbol: 'workspace' },
    },
    label: `Release ${nameOf(window, ctx)}`,
  }
}

function close(ctx: CommandContext): CommandParse {
  const window = focusedWindow(ctx)
  if (window === null) return { kind: 'blocked', message: NEEDS_FOCUS }
  return {
    kind: 'call',
    call: { name: 'remove_window', input: { windowId: window.id } },
    label: `Close ${nameOf(window, ctx)}`,
  }
}

/** `rename` takes the rest of the line verbatim — case, spaces and all. It is
 *  the one place a token is not a keyword, so it reads the ORIGINAL words
 *  rather than the lowercased ones. */
function renameFrom(rest: readonly string[]): CommandParse {
  const name = rest.join(' ').trim()
  if (name === '') return { kind: 'none' }
  return {
    kind: 'call',
    call: { name: 'rename_workspace', input: { name } },
    label: `Rename the desk to "${name}"`,
  }
}
