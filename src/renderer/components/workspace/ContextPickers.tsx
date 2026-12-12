// The manual half of context binding: change the symbol, change the timeframe.
//
// Everything the agent does to context is a tool call — `set_workspace_context`
// moves the whole desk, `set_window_context_binding` pins or releases one
// window. These pickers call the SAME store mutators, which are the same
// reducer functions, so a click here and a tool call there are the one action
// layer the app is built on. There is no second path into context, and there must
// not be one.
//
// The window pickers offer "Follow workspace" as a first-class choice rather
// than as an unpin gesture, because following is a state a trader has to be
// able to get back TO: pinning is the easy half.

import type { JSX } from 'react'
import { clsx } from 'clsx'
import { TIMEFRAMES, isSymbol } from '@shared/primitives'
import type { Symbol, Timeframe } from '@shared/primitives'
import { commonSymbols } from '@shared/symbol-universe'
import type { FinancialWindow, ResolvedWindowContext } from '@shared/workspace'
import { Menu } from '@/components/ui/Menu'
import type { MenuOption } from '@/components/ui/Menu'
import { MarketPicker } from '@/components/ui/MarketPicker'
import { useMarketStore } from '@/stores/marketStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'

/** A window binding is either a concrete value or the word that means follow. */
type SymbolChoice = 'workspace' | Symbol
type TimeframeChoice = 'workspace' | Timeframe

const TIMEFRAME_OPTIONS: readonly MenuOption<Timeframe>[] = TIMEFRAMES.map((timeframe) => ({
  value: timeframe,
  label: timeframe,
}))

/**
 * Markets given a button of their own beside the search.
 *
 * Three, which is what the row held when three was the whole universe, so the
 * common case costs exactly the click it always did. They come from the venue
 * busiest-first rather than from a constant, and the desk's own market is
 * always among them however far down the listing it sits — a switch that
 * cannot show you where you are is a switch you have to open to read.
 */
const QUICK_MARKETS = 3

function quickMarkets(active: Symbol): readonly Symbol[] {
  const common = commonSymbols(QUICK_MARKETS)
  if (common.includes(active)) return common
  return [active, ...common.slice(0, QUICK_MARKETS - 1)]
}

/* ── Workspace context ──────────────────────────────────────────────────── */

/**
 * The desk's market: a few buttons, and a search for everything else.
 *
 * This was three buttons and nothing more, and the docblock that stood here
 * said why — switching asset is the most common thing a trader does, a menu
 * costs a click to learn that the choice even exists, and laid out flat the
 * options ARE the label. It also said what to do when the list grew: "if that
 * list ever grows past four or five, this becomes a Menu". The list has since grown
 * to the venue's whole listing, so this is that, with the flat row kept for the
 * part of it that a flat row still serves.
 *
 * The split is by usage rather than by taste. The busiest three markets are
 * where nearly every switch goes and they keep their one-click row; the tail is
 * reached by typing, which is the only interaction that scales to several
 * hundred. `Ctrl+1..9` bind to the same busiest-first order, so the keyboard
 * and the row agree about what is quick.
 *
 * It subscribes to `universe` rather than reading `commonSymbols()` alone,
 * because that module is a plain cache: without a subscription the row would
 * render empty at boot and never repaint when the venue answered.
 */
export function WorkspaceSymbolSwitch(): JSX.Element {
  const symbol = useWorkspaceStore((st) => st.workspace.context.symbol)
  const setWorkspaceContext = useWorkspaceStore((st) => st.setWorkspaceContext)
  useMarketStore((st) => st.universe)

  const quick = quickMarkets(symbol)

  return (
    <div className="seg" role="radiogroup" aria-label="Workspace symbol" data-testid="symbol-switch">
      {quick.map((option) => {
        const active = option === symbol
        return (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={active}
            className="seg-item"
            data-active={active}
            title={
              active
                ? 'The desk is on ' + option
                : 'Switch the desk to ' + option + ' — pinned windows keep their own symbol'
            }
            onClick={() => setWorkspaceContext({ symbol: option })}
            data-testid={'symbol-switch-' + option}
          >
            {option}
          </button>
        )
      })}
      <MarketPicker
        label="Search markets"
        title="Point the desk at any market the venue lists"
        value={symbol}
        onSelect={(next) => {
          if (isSymbol(next)) setWorkspaceContext({ symbol: next })
        }}
        align="start"
        className="seg-item"
        testId="symbol-search"
      >
        <span aria-hidden>⌕</span>
      </MarketPicker>
    </div>
  )
}

/** The desk's timeframe. Only charts render it, but it is desk state — a chart
 *  added later reads it, so it is settable before one exists. */
export function WorkspaceTimeframePicker(): JSX.Element {
  const timeframe = useWorkspaceStore((st) => st.workspace.context.timeframe)
  const setWorkspaceContext = useWorkspaceStore((st) => st.setWorkspaceContext)

  return (
    <Menu
      label="Workspace timeframe"
      title="The interval every following chart draws"
      options={TIMEFRAME_OPTIONS}
      value={timeframe}
      onSelect={(next) => setWorkspaceContext({ timeframe: next })}
      className="chip-pick"
      testId="workspace-timeframe"
    >
      {timeframe}
    </Menu>
  )
}

/* ── Window bindings ────────────────────────────────────────────────────── */

/**
 * One window's symbol, from its own header.
 *
 * The trigger keeps saying exactly what the static chip said before it —
 * the RESOLVED symbol and the pin mark — because the header's job is to state
 * what this window is showing. That it opens is the addition.
 */
export function WindowSymbolPicker({
  window,
  resolved,
  pinned,
}: {
  window: FinancialWindow
  resolved: ResolvedWindowContext
  pinned: boolean
}): JSX.Element {
  const workspaceSymbol = useWorkspaceStore((st) => st.workspace.context.symbol)
  const setWindowContextBinding = useWorkspaceStore((st) => st.setWindowContextBinding)
  useMarketStore((st) => st.universe)

  return (
    <MarketPicker
      label={'Symbol for ' + (window.title ?? window.type)}
      title={
        pinned
          ? 'Pinned — does not follow the workspace symbol'
          : 'Follows the workspace — pick a symbol to pin it'
      }
      value={window.contextBinding.symbol}
      follow={{ label: 'Follow workspace', hint: workspaceSymbol }}
      onSelect={(next) => {
        const choice: SymbolChoice | null =
          next === 'workspace' ? 'workspace' : isSymbol(next) ? next : null
        if (choice !== null) setWindowContextBinding({ windowId: window.id, symbol: choice })
      }}
      align="end"
      className={clsx('win-sym win-pick', pinned && 'win-sym-pinned')}
      testId={'window-symbol-' + window.id}
    >
      {resolved.symbol}
      {pinned && (
        <span aria-hidden className="win-pin">
          •
        </span>
      )}
    </MarketPicker>
  )
}

/** One chart's interval. Same three rules as the symbol, applied to time. */
export function WindowTimeframePicker({
  window,
  resolved,
}: {
  window: FinancialWindow
  resolved: ResolvedWindowContext
}): JSX.Element {
  const workspaceTimeframe = useWorkspaceStore((st) => st.workspace.context.timeframe)
  const setWindowContextBinding = useWorkspaceStore((st) => st.setWindowContextBinding)

  const options: MenuOption<TimeframeChoice>[] = [
    { value: 'workspace', label: 'Follow workspace', hint: workspaceTimeframe },
    ...TIMEFRAME_OPTIONS,
  ]

  // What the menu marks is what the window RESOLVES through, which is not
  // always its binding: a chart created as `{timeframe: '15m'}` with no binding
  // reads 15m and ignores the desk, so marking "follow" there would describe a
  // window that is not following. See resolveTimeframe for the three rules.
  const bound: TimeframeChoice =
    window.contextBinding.timeframe ??
    (window.type === 'chart' && window.config.timeframe !== undefined
      ? window.config.timeframe
      : 'workspace')

  return (
    <Menu
      label={'Timeframe for ' + (window.title ?? window.type)}
      title={
        bound === 'workspace'
          ? 'Follows the workspace — pick an interval to pin it'
          : 'Pinned — does not follow the workspace timeframe'
      }
      options={options}
      value={bound}
      onSelect={(next) => setWindowContextBinding({ windowId: window.id, timeframe: next })}
      align="end"
      className={clsx('win-tf win-pick', bound !== 'workspace' && 'win-sym-pinned')}
      testId={'window-timeframe-' + window.id}
    >
      {resolved.timeframe}
    </Menu>
  )
}
