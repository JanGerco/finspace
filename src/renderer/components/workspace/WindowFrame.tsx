// Window chrome — a compact header and a body, nothing else.
//
// Every financial window wears this frame. The header is mono/tracked/uppercase
// at 10px and carries the four things a window header needs: title, the symbol it is
// actually showing, its configuration affordances, and a close button. It is
// also the window's HANDLE — the one strip that is never content, which is why
// the move gesture lives here and the grip mark says so.
//
// The border is the focus signal, and it does NOT animate: a border that eases
// in makes "which window is active" a thing you wait to learn.

import type { JSX, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { clsx } from 'clsx'
import { FINANCIAL_WINDOW_TYPES, isSymbolScopedWindowType, toJsonSchema } from '@shared/workspace'
import type {
  ConfigureWindowArgs,
  FinancialWindow,
  FinancialWindowType,
  ResolvedWindowContext,
} from '@shared/workspace'
// Deeper than the package's public surface, deliberately: the patch schemas are
// the description the third chip is generated from, and index.ts re-exports
// WINDOW_CONFIG_SCHEMAS but not WINDOW_CONFIG_PATCH_SCHEMAS.
import { WINDOW_CONFIG_PATCH_SCHEMAS } from '@shared/workspace/schemas'
import { Menu } from '@/components/ui/Menu'
import type { MenuOption } from '@/components/ui/Menu'
import { useMarketStore } from '../../stores/marketStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { WindowSymbolPicker, WindowTimeframePicker } from './ContextPickers'

/**
 * The fixture stamp.
 *
 * Headers are compact and undecorated, and this is not decoration.
 * A window of synthetic prices that looks exactly like a window of real ones is
 * the most harmful thing this app can put on screen, and the status bar alone
 * does not carry that: it says so once, at 10px, in the strip along the bottom
 * that a trader reads when they are looking for it and never otherwise. The
 * observed failure is not that someone is deceived outright — it is that a desk
 * of invented numbers comes to feel vaguely WRONG for an hour before anyone
 * checks why. So every window says it too, at the same x-position, which makes
 * the desk read as a column of amber down its left edge.
 *
 * A null source means main has not answered yet. Claiming either venue before
 * being told is the same lie in the other direction, so it stays silent.
 */
function FixtureMark(): JSX.Element | null {
  const source = useMarketStore((st) => st.source)
  if (source !== 'fixture') return null
  return (
    <span
      className="win-sim"
      title="Synthetic prices from the fixture venue — nothing in this window is real."
      data-testid="window-sim"
    >
      sim
    </span>
  )
}

/* ── Per-type configuration ───────────────────────────────────────────────
   The third chip (KNOWN-ISSUES 5): order-book depth, derivatives mode,
   tape length, and whether the positions table narrows to the desk symbol.
   Every one of those was AGENT-ONLY — `configure_window` could set them and a
   hand could not, so a window added by hand kept its schema default until
   somebody asked the agent to change it. That was the one place the manual
   controls stopped short of the agent.

   It calls `configureWindow` on the store, which is the same reducer function
   the tool dispatches to. There is no second configuration path, exactly as
   there is no second context path — see the note at the top of ContextPickers.

   The controls are GENERATED from `WINDOW_CONFIG_PATCH_SCHEMAS`, through the
   same `toJsonSchema` that builds the schema the model is handed. That is the
   point rather than a convenience: the chip and the agent's action space are
   two renderings of one description, so a field added to a config grows a
   control here in the same commit, and a field removed cannot leave a stale
   control behind. A type with nothing left after the exclusion below — `chart`
   and `market-stats`, whose config is symbol and timeframe — renders no chip
   at all rather than an empty menu.                                        */

/** Fields the header's OTHER two chips already own.
 *
 *  `symbol` is excluded rather than absent: it is in almost every patch schema,
 *  and offering it here would be a second door onto context AND the wrong one —
 *  setting `config.symbol` PINS a window, which is the thing WindowSymbolPicker
 *  says out loud and this chip would say silently. */
const COVERED_ELSEWHERE = new Set(['symbol', 'timeframe'])

/** The slice of JSON Schema the config patches actually produce. */
interface ConfigProperty {
  type?: string
  enum?: readonly unknown[]
  minimum?: number
  maximum?: number
}

/**
 * Candidate values for a bounded number, filtered by the schema's own bounds.
 *
 * The ladder is a judgement about what is USEFUL — nobody wants a hundred-entry
 * depth menu — while the bounds stay the schema's, so widening `depth` widens
 * this menu and narrowing it drops the entries that would now be refused. A
 * value off the ladder is not lost: `withCurrent` puts whatever the window is
 * actually on back into the list.
 */
const NUMBER_LADDER = [5, 10, 20, 50, 100, 200] as const

/**
 * English for the schema's names. The schema decides WHAT exists and which
 * values are legal; this table only supplies words, and a field with no entry
 * still gets a working control under its own key. Nothing here can make a
 * control appear or disappear — that is the property worth keeping.
 */
const FIELD_NAMES: Record<string, string> = {
  depth: 'Depth',
  mode: 'Mode',
  limit: 'Rows',
  followsWorkspaceSymbol: 'Scope',
}

const FIELD_HINTS: Record<string, string> = {
  depth: 'Levels of the book shown on each side',
  mode: 'What this derivatives window reads',
  limit: 'Rows of tape kept on screen',
  followsWorkspaceSymbol: 'Whether the table narrows to the desk symbol',
}

/** Keyed `field:encodedValue`. `trigger` is the word a 24px header can afford;
 *  `label` is the one the open menu has room to say properly. */
const VALUE_WORDS: Record<string, { label: string; trigger?: string }> = {
  'mode:funding': { label: 'Funding' },
  'mode:open-interest': { label: 'Open interest', trigger: 'oi' },
  'mode:summary': { label: 'Summary' },
  'followsWorkspaceSymbol:true': { label: 'This desk symbol only', trigger: 'desk' },
  'followsWorkspaceSymbol:false': { label: 'Every open position', trigger: 'book' },
}

function humanize(value: string): string {
  const spaced = value.replace(/-/g, ' ')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

interface ConfigField {
  key: string
  /** The chip's word for itself: `depth`, `mode`, `rows`, `scope`. Without it
   *  the header would carry a bare `20` beside a bare `BTC`. */
  tag: string
  /** Sentence case, for the accessible name. */
  name: string
  hint: string
  /** True when the values are numbers, so an off-ladder current value sorts
   *  INTO the list rather than onto the end of it. */
  numeric: boolean
  options: readonly MenuOption<string>[]
  /** Menu values are strings — that is the Menu contract — and the reducer
   *  wants the JSON type back. */
  decode: (value: string) => string | number | boolean
  /** Compact trigger word per encoded value. */
  triggers: Readonly<Record<string, string>>
}

/**
 * One cast, in one place, with its reason: the key comes from the schema, so
 * the compiler cannot know which member of the config union it belongs to.
 *
 * This is not a hole. The reducer re-validates every patch against the window's
 * REAL type and answers INVALID_CONFIG if this file ever gets it wrong — and as
 * of Part 2 that answer is on screen instead of being swallowed.
 */
function patchFor(key: string, value: string | number | boolean): ConfigureWindowArgs['config'] {
  return { [key]: value } as ConfigureWindowArgs['config']
}

function buildField(key: string, property: ConfigProperty): ConfigField | null {
  const numeric = property.type === 'integer' || property.type === 'number'

  const values: readonly (string | number | boolean)[] = Array.isArray(property.enum)
    ? property.enum.filter((value): value is string => typeof value === 'string')
    : property.type === 'boolean'
      ? [true, false]
      : numeric
        ? NUMBER_LADDER.filter(
            (n) =>
              (property.minimum === undefined || n >= property.minimum) &&
              (property.maximum === undefined || n <= property.maximum),
          )
        : []

  // A shape this file cannot draw a control for is SKIPPED rather than guessed
  // at — a control that submits the wrong kind of value is worse than a missing
  // one, and a skip is visible: the field simply has no chip, which is what the
  // parity test in WindowFrame.test.tsx fails on.
  if (values.length === 0) return null

  const name = FIELD_NAMES[key] ?? humanize(key)
  const triggers: Record<string, string> = {}
  const options = values.map((value) => {
    const encoded = String(value)
    const words = VALUE_WORDS[key + ':' + encoded]
    triggers[encoded] = words?.trigger ?? encoded
    return { value: encoded, label: words?.label ?? humanize(encoded) }
  })

  return {
    key,
    tag: name.toLowerCase(),
    name,
    hint: FIELD_HINTS[key] ?? name,
    numeric,
    options,
    decode:
      property.type === 'boolean'
        ? (value): boolean => value === 'true'
        : numeric
          ? (value): number => Number(value)
          : (value): string => value,
    triggers,
  }
}

function fieldsFor(type: FinancialWindowType): readonly ConfigField[] {
  const properties = toJsonSchema(WINDOW_CONFIG_PATCH_SCHEMAS[type]).properties
  if (typeof properties !== 'object' || properties === null) return []
  return Object.entries(properties as Record<string, ConfigProperty>)
    .filter(([key]) => !COVERED_ELSEWHERE.has(key))
    .map(([key, property]) => buildField(key, property))
    .filter((field): field is ConfigField => field !== null)
}

/** Derived once, at module load: the schemas are static, and rebuilding six
 *  JSON Schemas on every header render is a lot of work to reach the same six
 *  answers. */
const CONFIG_FIELDS = Object.fromEntries(
  FINANCIAL_WINDOW_TYPES.map((type) => [type, fieldsFor(type)]),
) as Record<FinancialWindowType, readonly ConfigField[]>

/** The window's current value, always present in the list. The agent can set a
 *  depth of 37, and a menu that marks nothing tells the user their window is on
 *  none of these — which is false. */
function withCurrent(field: ConfigField, value: string | undefined): readonly MenuOption<string>[] {
  if (value === undefined || field.options.some((option) => option.value === value)) {
    return field.options
  }
  const extra: MenuOption<string> = { value, label: field.triggers[value] ?? value }
  const widened = [...field.options, extra]
  return field.numeric ? widened.sort((a, b) => Number(a.value) - Number(b.value)) : widened
}

/**
 * The configuration chips for one window — none at all for a type with nothing
 * left to configure once the symbol and timeframe chips have had theirs.
 */
function WindowConfigPickers({ window }: { window: FinancialWindow }): JSX.Element | null {
  const configureWindow = useWorkspaceStore((st) => st.configureWindow)
  const fields = CONFIG_FIELDS[window.type]
  if (fields.length === 0) return null

  // Indexed by a key the discriminated union cannot narrow to: the fields are
  // the schema's, not the compiler's. See `patchFor` for why that is safe.
  const config = window.config as Record<string, unknown>

  return (
    <>
      {fields.map((field) => {
        const raw = config[field.key]
        const value = raw === undefined ? undefined : String(raw)
        return (
          <Menu
            key={field.key}
            label={field.name + ' for ' + (window.title ?? window.type)}
            title={field.hint}
            options={withCurrent(field, value)}
            value={value}
            onSelect={(next) => configureWindow(window.id, patchFor(field.key, field.decode(next)))}
            align="end"
            className="win-tf win-pick"
            testId={'window-config-' + window.id + '-' + field.key}
          >
            {/* Faint, because it is the label and the value is the reading.
                "depth 20" beside "BTC" and "15m" is a header a trader can scan;
                a bare "20" in that row is a number with no noun. */}
            <span className="text-[rgb(var(--fg-faint))]">{field.tag}</span>
            <span className="ml-1">
              {value === undefined ? '—' : (field.triggers[value] ?? value)}
            </span>
          </Menu>
        )
      })}
    </>
  )
}

interface WindowFrameProps {
  window: FinancialWindow
  /** What this window is actually showing right now — the RESOLVED context,
   *  not `config`. A window bound to the workspace has no symbol of its own. */
  resolved: ResolvedWindowContext
  /** True while this window is pinned to its own symbol, so the header can say
   *  so. Without this, "switch everything to SOL except the BTC chart" leaves
   *  no visible trace of WHY one window stayed behind. */
  pinned: boolean
  highlighted: boolean
  /**
   * True while this is the window the keyboard acts on.
   *
   * `--border-strong` is already this app's vocabulary for an active window —
   * it is what `.win:hover` uses — so focus says the same thing the pointer
   * already says, and stays said after the pointer leaves. Nothing else: a
   * cursor on a trading desk competing with six windows of red and green is a
   * cursor that costs more than it is worth.
   */
  focused?: boolean
  /** True while this window is the one being carried — it stays in its slot,
   *  dimmed, and a ghost follows the cursor instead. */
  moving?: boolean
  /** True while a drop here would do something to this window — trade places
   *  with the one being carried, or give up half its slot to it. */
  dropTarget?: boolean
  onClose: () => void
  /** Makes this the focused window. Fires on pointer-down ANYWHERE in the
   *  frame, including the parts that own the pointer for their own reasons —
   *  saying "this one" costs nothing and takes nothing away from the chart. */
  onFocus?: (event: ReactPointerEvent<HTMLElement>) => void
  /** Starts a move. The HEADER is the handle: the body of a window belongs to
   *  the chart it pans and the table it selects. */
  onMoveStart?: (event: ReactPointerEvent<HTMLElement>) => void
  children: ReactNode
}

export function WindowFrame({
  window,
  resolved,
  pinned,
  highlighted,
  focused = false,
  moving = false,
  dropTarget = false,
  onClose,
  onFocus,
  onMoveStart,
  children,
}: WindowFrameProps): JSX.Element {
  return (
    <section
      className={clsx(
        'win',
        highlighted && 'win-flash',
        // A utility over the token rather than a new CSS class: this is the
        // pattern App.tsx and Composer.tsx already use over these same variables.
        focused && 'border-[rgb(var(--border-strong))]',
      )}
      // Pointer-down, not click: focus has to be set BEFORE the gesture it
      // begins, so that grabbing a window's header and dragging it also makes
      // it the window `P` acts on. It is deliberately on the frame rather than
      // the header — clicking anywhere in a window is how a person says "this
      // one", including in the middle of the chart they are reading.
      onPointerDown={onFocus}
      data-testid={`window-${window.id}`}
      data-window-type={window.type}
      data-focused={focused || undefined}
      data-moving={moving || undefined}
      data-drop-target={dropTarget || undefined}
      aria-label={window.title ?? window.type}
    >
      {/* The header is the drag handle, and now the ONLY one by default: the
          body of a window belongs to the chart it pans and the table it
          selects, which is why grabbing the middle of a chart used to do
          nothing at all. Holding Alt still lifts a window from anywhere (see
          WorkspaceGrid) — that is the exception, and this strip is the rule. */}
      <header
        className="win-head"
        title="Drag to move — drop on the middle of another window to swap them"
        onPointerDown={onMoveStart}
        data-testid={`window-head-${window.id}`}
      >
        {/* Drawn, not written: a grip mark is what makes "this strip is the
            handle" true at a glance, and the answer to a header that looked
            like a label. It is CSS dots rather than a glyph so it cannot come
            out as a missing-character box in a font that lacks one. */}
        <span className="win-grip" aria-hidden />
        {/* Before the title, not after it: the stamp qualifies everything the
            window goes on to say, and a reader who scans left-to-right should
            meet the qualification first. It also lands in the same column on
            every window, which is what makes six of them read as a condition
            on the desk rather than six separate labels. */}
        <FixtureMark />
        <span className="win-title t-label">{window.title ?? window.type}</span>

        {/* The symbol and the timeframe are the window's configuration
            affordances, so they are the header's controls rather than
            two more labels. A type with no symbol of its own — positions,
            which is keyed by address — keeps the plain chip: offering to pin
            it would promise a binding its body does not read. */}
        <span className="win-head-meta">
          {isSymbolScopedWindowType(window.type) ? (
            <WindowSymbolPicker window={window} resolved={resolved} pinned={pinned} />
          ) : (
            <span
              className={clsx('win-sym', pinned && 'win-sym-pinned')}
              title={
                pinned ? 'Pinned — does not follow the workspace symbol' : 'Follows the workspace'
              }
              data-testid={`window-symbol-${window.id}`}
            >
              {resolved.symbol}
              {pinned && <span aria-hidden className="win-pin">•</span>}
            </span>
          )}
          {window.type === 'chart' && <WindowTimeframePicker window={window} resolved={resolved} />}
          {/* Third, and last: whatever is left of this type's config once the
              two chips above have taken the symbol and the timeframe. */}
          <WindowConfigPickers window={window} />
        </span>

        <button
          type="button"
          className="win-close"
          onClick={onClose}
          aria-label={`Close ${window.title ?? window.type}`}
          data-testid={`window-close-${window.id}`}
        >
          &times;
        </button>
      </header>

      <div className="win-body">{children}</div>
    </section>
  )
}
