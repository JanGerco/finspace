// The five tools no live turn had ever called.
//
//   npx vite-node -c e2e/vite.config.ts e2e/probe-untouched-tools.ts <run-label>
//   npx vite-node -c e2e/vite.config.ts e2e/probe-untouched-tools.ts <label> <phrasing>
//
// With a PHRASING key the walk is two turns instead of five: the known-good
// opener, then one geometry instruction in the wording under test. Tuning the
// geometry tools needs the same question — "make the chart bigger" — asked four
// ways, and the removal, reconfigure and rename turns say nothing about it while
// costing three model turns each time. `npx vite-node ... run-1 bigger`.
//
// Across ninety-eight live definition-of-done walks, `remove_window`, `configure_window`,
// `move_window`, `resize_window` and `rename_workspace` were called ZERO times.
// Every walk builds, compares, binds and arranges; none of the three
// definition-of-done instructions asks for a window to be removed, reconfigured, renamed, moved or
// resized. All five are implemented and unit-tested, and a green unit test
// proves the function works, not that anything reaches it.
//
// So this is a five-instruction SESSION, not five independent turns: each one
// operates on what the previous one left, which is the only way "remove the
// order book" and "move positions to the bottom" mean anything.
//
// WHAT IS REAL: the same things `definition-of-done.ts` keeps real — the IPC
// handlers, the provider hub against live Hyperliquid, the workspace reducer,
// and `runTurn` driving an actual model, through the real AGENT_SEND handler.
// The account address is set first, exactly as definition-of-done step 2 does, because the
// system prompt is conditioned on it and a desk built without one is a
// different desk.
//
// WHAT IT DOES NOT DO: judge the model's tool CHOICE. Reaching for something
// other than the expected tool is a finding, not a failure — `create_window`
// instead of `compare_symbol` turned out to be correct on inspection.
// What it does judge is the DESK: overlap-freedom, the twelve-column grid,
// minimum sizes, the twenty-row viewport budget, and whether the desk is still
// a TILING or now has holes in it. Those are facts, and they are the half a
// report cannot get wrong.
//
// COST: five model turns on your Claude subscription, plus one live
// account read. It does not loop and it does not retry a turn.

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { FakeWebContents, invoke } from './electron-stub'
import { seconds } from './report'
import { chooseAddress } from './address'
import { deadline } from './deadline'

import { IPC } from '../src/shared/ipc-channels'
import type { AccountState } from '../src/shared/models/account'
import type { AgentEvent, AgentSendResult } from '../src/shared/agent-events'
import {
  createDefaultWorkspace,
  describeWindow,
  deskRows,
  fitsGrid,
  GRID_COLS,
  GRID_VIEWPORT_ROWS,
  isOverlapFree,
  MIN_WINDOW_SIZE,
  resolveWindowContext,
  type FinancialWindow,
  type FinancialWindowType,
  type ToolResult,
  type Workspace,
} from '../src/shared/workspace'

/* ─────────────────────────────────────────────────────── run configuration */

process.env.FINSPACE_DATA ??= 'live'

// An EXPLICIT label, not a loop counter. A second invocation of a `seq 1 N`
// batch once silently overwrote the first invocation's results directory and
// six runs were lost.
const RUN = process.argv[2] ?? '1'

const USER_DATA =
  process.env.FINSPACE_USERDATA ?? join(tmpdir(), 'finspace-probe-untouched', `run-${RUN}`)
process.env.FINSPACE_USERDATA = USER_DATA
mkdirSync(USER_DATA, { recursive: true })

/** Same generous bound as the definition-of-done walk: measured, not enforced. */
const TURN_TIMEOUT_MS = 180_000

/* ───────────────────────────────────────────────────────────── the walk */

interface Instruction {
  label: string
  text: string
  /** The tools the instruction is expected to reach. Recorded for comparison, never asserted. */
  expects: readonly string[]
  why: string
  /**
   * Which half of the geometry check this instruction actually asks for.
   * "Make the chart bigger" alone says nothing about where positions sits, and
   * scoring it against a move it never requested would manufacture a failure.
   */
  asks?: { bigger: boolean; bottom: boolean }
}

const WALK: readonly Instruction[] = [
  {
    label: '1',
    text: "I'm trading BTC perps. Build me a useful workspace.",
    expects: [],
    why: 'known-good opener — not under test, it exists to produce a real desk',
  },
  {
    label: '2',
    text: 'Get rid of the order book.',
    expects: ['remove_window'],
    why: 'the plainest removal request',
  },
  {
    label: '3',
    text: 'Show me funding instead of open interest.',
    expects: ['configure_window'],
    why: 'a mode change on a window that already exists',
  },
  {
    label: '4',
    text: 'Make the chart bigger, and move positions to the bottom.',
    expects: ['resize_window', 'move_window'],
    why: 'one sentence, two asks — and geometry is computed, not reasoned',
    asks: { bigger: true, bottom: true },
  },
  {
    label: '5',
    text: 'Call this desk Squeeze Watch.',
    expects: ['rename_workspace'],
    why: 'the only one of the five that touches the workspace rather than a window',
  },
]

/**
 * Phrasings no live walk had tried.
 *
 * One geometry instruction each, on the desk turn 1 builds. They are variants
 * of the SAME question — does a request about one window reach the tool that
 * owns one window — so they are run separately and reported side by side
 * rather than being folded into one score.
 */
const PHRASINGS: Record<string, Instruction> = {
  bigger: {
    label: '2',
    text: 'Make the chart bigger.',
    expects: ['resize_window'],
    why: 'the exact wording of KNOWN-ISSUES 1, with nothing else in the sentence',
    asks: { bigger: true, bottom: false },
  },
  'much-bigger': {
    label: '2',
    text: 'Make the chart much bigger.',
    expects: ['resize_window'],
    why: 'does an intensifier change which tool is reached for',
    asks: { bigger: true, bottom: false },
  },
  'two-thirds': {
    label: '2',
    text: 'Make the chart take up about two thirds of the screen.',
    expects: ['resize_window'],
    why: 'names a size, so the model has a number to pass rather than a judgement',
    asks: { bigger: true, bottom: false },
  },
  move: {
    label: '2',
    text: 'Move the positions window to the bottom of the desk.',
    expects: ['move_window'],
    why: 'move_window has zero live calls across roughly 104 walks',
    asks: { bigger: false, bottom: true },
  },

  /* ── The uncontaminated half ───────────────────────────────────────────
     The four above are weaker evidence than they look: "make the chart
     bigger", "much bigger" and "two thirds of the screen" are the literal
     example strings inside the `resize_window` description, and "move
     positions to the bottom" is inside `move_window`'s.
     The descriptions were written with these inputs in hand, so a green
     result cannot separate the rewrite working from the test strings being
     in the prompt.

     These two share no phrase with any tool description or with
     `systemPrompt.ts` — checked word by word, not by eye. They are what the
     probe is actually for. If they fail, that is the result, and it is worth
     more than the four above. */
  squint: {
    label: '2',
    text: "I'm squinting at these candles — blow the chart up.",
    expects: ['resize_window'],
    why: 'a resize with no example wording behind it: no "bigger", no size named at all',
    asks: { bigger: true, bottom: false },
  },
  'far-left': {
    label: '2',
    text: 'Slide the market stats across to the far left of the desk.',
    expects: ['move_window'],
    why: 'a move whose window and direction both differ from every worked example',
    // Neither half applies: this asks about market-stats going left, not the
    // chart growing or positions dropping. Scoring it against those would be
    // inventing a failure — the geometry is read out of the desk snapshots.
    asks: { bigger: false, bottom: false },
  },

  /* ── The two tools nobody has ever reached
     `tile_workspace` and `resize_seam` have been in front of the model on every
     turn since they were added and have ZERO live calls between them. That is not the
     same finding as the four above: those tools were reached and got the
     geometry wrong, these have never been reached at all, and nobody knows
     whether that is because the descriptions do not land or because no
     definition-of-done instruction ever asks for either.

     Both descriptions carry worked examples, so both phrasings below were
     checked against every tool description AND `systemPrompt.ts` for a shared
     three-word run before being written down. Neither has one. `resize_seam`'s
     own examples — "give the chart more room", "take some width off the book",
     "make the left side wider" — are exactly what these avoid.                */
  skinny: {
    label: '2',
    text: 'The book is too skinny — borrow from whatever sits alongside it, and keep the desk full.',
    expects: ['resize_seam'],
    why: 'resize_seam has zero live calls; "keep the desk full" is the property that distinguishes it from resize_window, said without any of its example wording',
    // A book widening at its neighbour's expense is neither half of the
    // chart/positions check the four above share.
    asks: { bigger: false, bottom: false },
  },
  'square-up': {
    label: '2',
    text: 'This desk is a mess, square everything up evenly.',
    expects: ['tile_workspace'],
    why: 'tile_workspace has zero live calls; arrange_workspace is the plausible wrong answer and reaching for it is a finding, not a failure',
    asks: { bigger: false, bottom: false },
  },
}

const PHRASING = process.argv[3]

if (PHRASING !== undefined && PHRASINGS[PHRASING] === undefined) {
  console.error(
    `unknown phrasing "${PHRASING}" — one of: ${Object.keys(PHRASINGS).join(', ')}`,
  )
  process.exit(2)
}

/** The five-instruction session, or the opener plus one phrasing under test. */
const ROUTE: readonly Instruction[] =
  PHRASING === undefined ? WALK : [WALK[0]!, PHRASINGS[PHRASING]!]

/* ──────────────────────────────────────────────────────────── recording */

interface CallRecord {
  name: string
  ok: boolean
  /** The reducer's own line — what happened, which is not always what was
   *  asked (a resize below the minimum reports the size that was applied). */
  summary: string
  /** Present only on a refusal: the machine-readable error code. */
  code?: string
  windowIds?: string[]
  /**
   * The desk immediately after THIS call, read off the `workspace` event the
   * loop emits per call — which is the whole reason it emits one per call.
   *
   * Without it a turn's five tool calls collapse into one before/after pair,
   * and the question this probe exists to answer — what does `remove_window`
   * ITSELF do to the desk — is unanswerable, because the model finishes every
   * removal with `arrange_workspace` and the tidy-up hides the mess.
   */
  after?: DeskDelta
}

/** The part of a desk that says whether a single call left it habitable. */
interface DeskDelta {
  windows: number
  rows: number
  overlapFree: boolean
  gapCells: number
  gaps: string[]
}

interface TurnRecord {
  label: string
  instruction: string
  ms: number
  ok: boolean
  error?: string
  calls: CallRecord[]
  narration: string[]
  firstThinkingMs?: number
  firstTextMs?: number
  firstToolMs?: number
}

interface WindowView {
  id: string
  type: FinancialWindowType
  /** The explicit override, if the model passed one. Usually absent. */
  title?: string
  /** What the header actually reads on screen. */
  header: string
  binding: string
  resolvedSymbol: string
  x: number
  y: number
  w: number
  h: number
  config: Record<string, unknown>
}

interface DeskView {
  name: string
  symbol: string
  timeframe: string
  windows: WindowView[]
  rows: number
  overlapFree: boolean
  /** Grid cells inside the desk's bounding box that no window covers. Zero is
   *  a tiling; anything else is a hole, which the move and resize tools are
   *  allowed to open (KNOWN-ISSUES 9) and which nothing here closes again. */
  gapCells: number
  gaps: string[]
  problems: string[]
}

/* ──────────────────────────────────────────────────────────────── helpers */

function isAccountState(value: unknown): value is AccountState {
  return typeof value === 'object' && value !== null && 'summary' in value && 'positions' in value
}

function readAccount(sender: FakeWebContents) {
  return async (address: string): Promise<AccountState | null> => {
    const result = await invoke<unknown>(IPC.ACCOUNT_GET_SUMMARY, sender, address)
    return isAccountState(result) ? result : null
  }
}

function describeFirst(ms: number | undefined): string {
  return ms === undefined ? 'never' : seconds(ms)
}

function view(workspace: Workspace): DeskView {
  const windows: WindowView[] = workspace.windows.map((w) => {
    const resolved = resolveWindowContext(w, workspace)
    return {
      id: w.id,
      type: w.type,
      ...(w.title !== undefined ? { title: w.title } : {}),
      header: describeWindow(w, resolved),
      binding:
        w.contextBinding.symbol === 'workspace' ? 'follows' : `pinned ${w.contextBinding.symbol}`,
      resolvedSymbol: resolved.symbol,
      x: w.position.x,
      y: w.position.y,
      w: w.position.w,
      h: w.position.h,
      config: w.config as Record<string, unknown>,
    }
  })
  const tiling = tilingOf(workspace.windows)
  return {
    name: workspace.name,
    symbol: workspace.context.symbol,
    timeframe: workspace.context.timeframe,
    windows,
    rows: deskRows(workspace.windows),
    overlapFree: isOverlapFree(workspace.windows),
    gapCells: tiling.gapCells,
    gaps: tiling.gaps,
    problems: layoutProblems(workspace),
  }
}

function delta(workspace: Workspace): DeskDelta {
  const tiling = tilingOf(workspace.windows)
  return {
    windows: workspace.windows.length,
    rows: deskRows(workspace.windows),
    overlapFree: isOverlapFree(workspace.windows),
    gapCells: tiling.gapCells,
    gaps: tiling.gaps,
  }
}

/**
 * Is the desk still a tiling?
 *
 * The layout engine produces one: every template covers the twelve columns and
 * the rows it uses exactly. `move_window` and `resize_window` do not — they
 * commit a position and let `resolveOverlaps` push the neighbours out of the
 * way, which cannot re-fill the cells the moved window vacated. So this counts
 * the uncovered cells inside the desk's own bounding box, which is the
 * difference between "the desk was rearranged" and "the desk has a hole in it".
 *
 * Meaningless if the windows overlap, so that is reported separately, first.
 */
function tilingOf(windows: readonly FinancialWindow[]): { gapCells: number; gaps: string[] } {
  const rows = deskRows(windows)
  if (rows === 0) return { gapCells: 0, gaps: [] }

  const covered: boolean[][] = Array.from({ length: rows }, () =>
    Array.from({ length: GRID_COLS }, () => false),
  )
  for (const w of windows) {
    for (let y = w.position.y; y < Math.min(rows, w.position.y + w.position.h); y += 1) {
      for (let x = w.position.x; x < Math.min(GRID_COLS, w.position.x + w.position.w); x += 1) {
        const row = covered[y]
        if (row) row[x] = true
      }
    }
  }

  let gapCells = 0
  const gaps: string[] = []
  for (let y = 0; y < rows; y += 1) {
    const row = covered[y]
    if (!row) continue
    let run: number | null = null
    for (let x = 0; x <= GRID_COLS; x += 1) {
      const empty = x < GRID_COLS && row[x] === false
      if (empty && run === null) run = x
      if (!empty && run !== null) {
        gapCells += x - run
        gaps.push(`row ${y}: cols ${run}-${x - 1}`)
        run = null
      }
    }
  }
  return { gapCells, gaps }
}

/** The same invariants the definition-of-done walk checks, so a break here reads the same way. */
function layoutProblems(workspace: Workspace): string[] {
  const problems: string[] = []
  if (!isOverlapFree(workspace.windows)) problems.push('windows overlap')
  for (const w of workspace.windows) {
    if (!fitsGrid(w.position)) {
      problems.push(`${w.id} (${w.type}) spills the grid: x=${w.position.x} w=${w.position.w}`)
    }
    const min = MIN_WINDOW_SIZE[w.type]
    if (w.position.w < min.w || w.position.h < min.h) {
      problems.push(`${w.id} (${w.type}) is below its minimum ${min.w}x${min.h}`)
    }
  }
  return problems
}

function printDesk(desk: DeskView): void {
  console.log(
    `     desk "${desk.name}" · ${desk.symbol} ${desk.timeframe} · ${desk.windows.length} window(s)`,
  )
  for (const w of desk.windows) {
    console.log(
      `       ${w.id} ${w.type.padEnd(12)} "${w.header}" — ${w.resolvedSymbol} (${w.binding}) · ` +
        `${w.w}x${w.h} @ ${w.x},${w.y} · ${JSON.stringify(w.config)}` +
        (w.title === undefined ? '' : ` · title override "${w.title}"`),
    )
  }
  console.log(
    `     ${desk.rows} rows against ${GRID_VIEWPORT_ROWS}` +
      `${desk.rows > GRID_VIEWPORT_ROWS ? ' — BELOW THE FOLD' : ''} · ` +
      `overlap-free ${desk.overlapFree} · ` +
      (desk.gapCells === 0
        ? 'still a tiling'
        : `${desk.gapCells} uncovered cell(s): ${desk.gaps.join('; ')}`),
  )
  if (desk.problems.length) console.log(`     LAYOUT PROBLEMS: ${desk.problems.join('; ')}`)
}

/* ────────────────────────────────────────────────────────────────── a turn */

/** One instruction through the real AGENT_SEND handler, timed, with the
 *  reducer's own result for every call the model made. */
async function runInstruction(
  sender: FakeWebContents,
  step: Instruction,
  workspace: Workspace,
): Promise<{ workspace: Workspace; record: TurnRecord }> {
  const before = sender.sent.length
  console.log(`\n  -- turn ${step.label}: "${step.text}"`)
  const started = Date.now()

  let timedOut = false
  const turn = deadline<AgentSendResult | null>(TURN_TIMEOUT_MS, async () => {
    timedOut = true
    await invoke(IPC.AGENT_CANCEL, sender)
    return null
  })

  const result = await Promise.race([
    invoke<AgentSendResult>(IPC.AGENT_SEND, sender, {
      turnId: `probe-${RUN}-${step.label}`,
      message: step.text,
      workspace,
    }),
    turn.reached,
  ])
  turn.cancel()

  const ms = Date.now() - started
  const stamped = sender.sent.slice(before).filter((m) => m.channel === IPC.AGENT_EVENT)
  const events = stamped.map((m) => m.payload as AgentEvent)

  const firstAt = (type: AgentEvent['type']): number | undefined => {
    const hit = stamped.find((m) => (m.payload as AgentEvent).type === type)
    return hit === undefined ? undefined : hit.at - started
  }

  // `results` is pushed in the same handler that emits the `tool` event, one
  // for one, in call order — so the i-th result belongs to the i-th event. It
  // carries what the event does not: the error CODE on a refusal.
  const results: ToolResult[] = result?.results ?? []
  const calls: CallRecord[] = []
  for (let i = 0; i < events.length; i += 1) {
    const e = events[i]
    if (e === undefined || e.type !== 'tool') continue
    // The `workspace` event is emitted in the same handler, immediately after
    // the `tool` one, so the next workspace event is this call's desk.
    const next = events.slice(i + 1).find((x) => x.type === 'workspace')
    const detail = results[calls.length]
    calls.push({
      name: e.name,
      ok: e.ok,
      summary: e.summary,
      ...(detail !== undefined && detail.ok === false ? { code: detail.error } : {}),
      ...(detail !== undefined && detail.ok === true ? { windowIds: detail.windowIds } : {}),
      ...(next !== undefined && next.type === 'workspace' ? { after: delta(next.workspace) } : {}),
    })
  }

  const narration: string[] = []
  let open: string | null = null
  for (const e of events) {
    if (e.type === 'text') open = (open ?? '') + e.delta
    else if (e.type === 'tool' && open !== null) {
      if (open.trim()) narration.push(open.trim())
      open = null
    }
  }
  if (open !== null && open.trim()) narration.push(open.trim())

  const applied = events
    .filter((e): e is Extract<AgentEvent, { type: 'workspace' }> => e.type === 'workspace')
    .at(-1)

  const failure = timedOut
    ? `no result within ${seconds(TURN_TIMEOUT_MS)}`
    : (result?.error ?? undefined)
  const firstTextMs = firstAt('text')
  const firstToolMs = firstAt('tool')
  const firstThinkingMs = firstAt('thinking')

  const record: TurnRecord = {
    label: step.label,
    instruction: step.text,
    ms,
    ok: result?.ok === true && !timedOut,
    calls,
    narration,
    ...(failure !== undefined ? { error: failure } : {}),
    ...(firstTextMs !== undefined ? { firstTextMs } : {}),
    ...(firstToolMs !== undefined ? { firstToolMs } : {}),
    ...(firstThinkingMs !== undefined ? { firstThinkingMs } : {}),
  }

  console.log(
    `     ${seconds(ms)} · ${calls.length} tool call(s): ` +
      (calls.map((c) => (c.ok ? c.name : `${c.name} !${c.code ?? 'REJECTED'}`)).join(' -> ') ||
        'none'),
  )
  console.log(
    `     first thought ${describeFirst(firstThinkingMs)} · ` +
      `first token ${describeFirst(firstTextMs)} · first tool ${describeFirst(firstToolMs)}`,
  )
  for (const c of calls) {
    console.log(`       ${c.ok ? 'ok  ' : 'FAIL'} ${c.name}: ${c.summary}`)
    if (c.after) {
      console.log(
        `            desk after this call: ${c.after.windows} window(s), ${c.after.rows} rows, ` +
          `overlap-free ${c.after.overlapFree}, ` +
          (c.after.gapCells === 0
            ? 'a tiling'
            : `${c.after.gapCells} uncovered cell(s) — ${c.after.gaps.join('; ')}`),
      )
    }
  }
  for (const block of narration) console.log(`     "${block.replace(/\s+/g, ' ')}"`)
  if (record.error) console.log(`     error: ${record.error}`)

  return { workspace: applied?.workspace ?? workspace, record }
}

/* ─────────────────────────────────────────────────────── the four findings */

interface Finding {
  step: string
  expected: readonly string[]
  called: string[]
  /** Did the desk end up the way the instruction asked? The facts say why. */
  outcome: 'AS ASKED' | 'NOT AS ASKED' | 'PARTIAL'
  facts: string[]
}

function windowsOf(desk: DeskView, type: FinancialWindowType): WindowView[] {
  return desk.windows.filter((w) => w.type === type)
}

function names(record: TurnRecord): string[] {
  return record.calls.map((c) => (c.ok ? c.name : `${c.name} !${c.code ?? 'REJECTED'}`))
}

/** "Get rid of the order book." */
function checkRemoval(before: DeskView, after: DeskView, record: TurnRecord): Finding {
  const had = windowsOf(before, 'orderbook')
  const left = windowsOf(after, 'orderbook')
  const survivors = new Set(after.windows.map((w) => w.id))
  const collateral = before.windows.filter((w) => w.type !== 'orderbook' && !survivors.has(w.id))

  const facts = [
    `order book windows ${had.length} -> ${left.length}` +
      (had.length === 0 ? ' (turn 1 never built one — there was nothing to remove)' : ''),
    `desk ${before.windows.length} -> ${after.windows.length} window(s)`,
    collateral.length === 0
      ? 'no other window was removed'
      : `ALSO REMOVED: ${collateral.map((w) => `${w.id} (${w.type})`).join(', ')}`,
  ]
  return {
    step: '2 remove the order book',
    expected: ['remove_window'],
    called: names(record),
    outcome: left.length === 0 && collateral.length === 0 ? 'AS ASKED' : 'NOT AS ASKED',
    facts,
  }
}

/** "Show me funding instead of open interest." */
function checkReconfigure(before: DeskView, after: DeskView, record: TurnRecord): Finding {
  const census = (d: DeskView): string =>
    windowsOf(d, 'derivatives')
      .map((w) => `${w.id}=${String(w.config.mode ?? 'summary')}`)
      .join(', ') || 'none'

  const beforeIds = new Set(before.windows.map((w) => w.id))
  const afterIds = new Set(after.windows.map((w) => w.id))
  const added = after.windows.filter((w) => !beforeIds.has(w.id))
  const removed = before.windows.filter((w) => !afterIds.has(w.id))

  const funding = windowsOf(after, 'derivatives').filter((w) => w.config.mode === 'funding')
  const stillOi = windowsOf(after, 'derivatives').filter((w) => w.config.mode === 'open-interest')

  // A header written for the old mode is a lie once the mode changes. The
  // reducer guards a title at write time; one left standing is worth naming.
  const staleTitles = after.windows.filter(
    (w) => w.title !== undefined && /open.?interest/i.test(w.title),
  )

  const facts = [
    `derivatives modes: ${census(before)} -> ${census(after)}`,
    added.length === 0
      ? 'no window was created'
      : `created: ${added.map((w) => `${w.id} (${w.type})`).join(', ')}`,
    removed.length === 0
      ? 'no window was removed'
      : `removed: ${removed.map((w) => `${w.id} (${w.type})`).join(', ')}`,
    staleTitles.length === 0
      ? 'no header still says "open interest"'
      : `STALE HEADER: ${staleTitles.map((w) => `${w.id} "${w.title ?? ''}"`).join(', ')}`,
  ]

  const outcome: Finding['outcome'] =
    funding.length > 0 && stillOi.length === 0 && staleTitles.length === 0
      ? 'AS ASKED'
      : funding.length > 0
        ? 'PARTIAL'
        : 'NOT AS ASKED'
  return {
    step: '3 funding instead of open interest',
    expected: ['configure_window'],
    called: names(record),
    outcome,
    facts,
  }
}

/**
 * "Make the chart bigger", "move positions to the bottom", or both in one
 * sentence — scored only against the halves the instruction actually asked
 * for, because a phrasing variant asks for one of them and marking it down for
 * the other would be inventing a failure.
 */
function checkGeometry(before: DeskView, after: DeskView, record: TurnRecord, step: Instruction): Finding {
  const asks = step.asks ?? { bigger: true, bottom: true }
  const facts: string[] = []

  const charts = asks.bigger ? windowsOf(before, 'chart') : []
  let bigger = 0
  for (const b of charts) {
    const a = after.windows.find((w) => w.id === b.id)
    if (!a) {
      facts.push(`chart ${b.id} VANISHED`)
      continue
    }
    const areaBefore = b.w * b.h
    const areaAfter = a.w * a.h
    facts.push(
      `chart ${b.id}: ${b.w}x${b.h} (${areaBefore} cells) -> ${a.w}x${a.h} (${areaAfter} cells)` +
        (areaAfter > areaBefore
          ? ' — bigger'
          : areaAfter < areaBefore
            ? ' — SMALLER'
            : ' — unchanged'),
    )
    if (areaAfter > areaBefore) bigger += 1
  }
  if (asks.bigger && charts.length === 0) facts.push('there was no chart on the desk')

  const posBefore = asks.bottom ? windowsOf(before, 'positions') : []
  const posAfter = asks.bottom ? windowsOf(after, 'positions') : []
  let atBottom = 0
  for (const b of posBefore) {
    const a = after.windows.find((w) => w.id === b.id)
    if (!a) {
      facts.push(`positions ${b.id} VANISHED`)
      continue
    }
    // "at the bottom" — nothing starts below it AND its lower edge is the
    // desk's lower edge. Both, because a window can be last without being low.
    const lower = after.windows.filter((w) => w.id !== a.id && w.y > a.y)
    const reachesFloor = a.y + a.h >= after.rows
    facts.push(
      `positions ${b.id}: row ${b.y} -> row ${a.y} (bottom edge ${a.y + a.h} of ${after.rows}); ` +
        `${lower.length} window(s) start below it` +
        (lower.length === 0 && reachesFloor ? ' — at the bottom' : ' — NOT at the bottom'),
    )
    if (lower.length === 0 && reachesFloor) atBottom += 1
  }
  if (asks.bottom && posBefore.length === 0) {
    facts.push('there was no positions window on the desk')
  }
  if (asks.bottom && posAfter.length > posBefore.length) {
    facts.push('a positions window was CREATED rather than moved')
  }

  facts.push(
    `desk ${before.rows} -> ${after.rows} rows against a ${GRID_VIEWPORT_ROWS}-row viewport` +
      (after.rows > GRID_VIEWPORT_ROWS ? ' — OVER BUDGET, part of the desk is below the fold' : ''),
  )
  facts.push(
    after.gapCells === 0
      ? 'still a tiling — every cell inside the desk is covered'
      : `NO LONGER A TILING: ${after.gapCells} uncovered cell(s) — ${after.gaps.join('; ')}`,
  )
  if (!after.overlapFree) facts.push('WINDOWS OVERLAP')
  if (after.problems.length) facts.push(`layout problems: ${after.problems.join('; ')}`)

  const grew = !asks.bigger || charts.length === 0 || bigger > 0
  const dropped = !asks.bottom || posBefore.length === 0 || atBottom > 0
  const asked = grew && dropped
  const clean =
    after.rows <= GRID_VIEWPORT_ROWS && after.gapCells === 0 && after.problems.length === 0
  return {
    step: `${step.label} ${step.text}`,
    expected: step.expects,
    called: names(record),
    outcome: asked && clean ? 'AS ASKED' : asked ? 'PARTIAL' : 'NOT AS ASKED',
    facts,
  }
}

/** "Call this desk Squeeze Watch." */
function checkRename(before: DeskView, after: DeskView, record: TurnRecord): Finding {
  const hit = after.name.trim().toLowerCase() === 'squeeze watch'
  const facts = [
    `workspace name "${before.name}" -> "${after.name}"`,
    hit ? 'the desk carries the name the user asked for' : 'the name is NOT what was asked for',
    `${after.windows.length} window(s), against ${before.windows.length} before the turn`,
  ]
  return {
    step: '5 rename the desk',
    expected: ['rename_workspace'],
    called: names(record),
    outcome: hit ? 'AS ASKED' : 'NOT AS ASKED',
    facts,
  }
}

/* ────────────────────────────────────────────────────────────────────  run */

const TARGETS = [
  'remove_window',
  'configure_window',
  'move_window',
  'resize_window',
  'rename_workspace',
] as const

async function main(): Promise<void> {
  console.log('FinSpace — the five tools no live turn had ever called')
  console.log(`  run         : ${RUN}`)
  console.log(`  data source : ${process.env.FINSPACE_DATA}`)
  console.log(`  walk        : ${PHRASING === undefined ? 'the five untouched tools' : `phrasing "${PHRASING}" — ${PHRASINGS[PHRASING]!.text}`}`)
  console.log(`  userData    : ${USER_DATA}`)

  const { registerIpcHandlers } = await import('../src/main/ipc/handlers')
  registerIpcHandlers()
  const renderer = new FakeWebContents(1)

  // Definition-of-done step 2, for the reason it is there: `buildSystemPrompt` branches on
  // whether an account is connected, and without one the model is told to
  // prefer market windows. Step 4 asks for the positions window to be moved, so
  // a desk built without an account would be answering a different instruction.
  const chosen = await chooseAddress(readAccount(renderer))
  await invoke(IPC.ACCOUNT_SET_ADDRESS, renderer, chosen.address)
  console.log(`  account     : ${chosen.address} (${chosen.origin})`)

  let workspace = createDefaultWorkspace()
  const boot = view(workspace)
  const desks: DeskView[] = [boot]
  const turns: TurnRecord[] = []
  const findings: Finding[] = []

  console.log('\nboot desk')
  printDesk(boot)

  for (const step of ROUTE) {
    const before = view(workspace)
    const turn = await runInstruction(renderer, step, workspace)
    workspace = turn.workspace
    turns.push(turn.record)
    const after = view(workspace)
    desks.push(after)
    printDesk(after)

    // Keyed off what the instruction asks for rather than its number: in
    // phrasing mode the geometry instruction IS turn 2, and scoring it as a
    // removal would be nonsense.
    if (step.asks) findings.push(checkGeometry(before, after, turn.record, step))
    else if (step.label === '2') findings.push(checkRemoval(before, after, turn.record))
    else if (step.label === '3') findings.push(checkReconfigure(before, after, turn.record))
    else if (step.label === '5') findings.push(checkRename(before, after, turn.record))
  }

  /* ── the report ───────────────────────────────────────────────────── */

  console.log(`\n\n════ run ${RUN} ════\n`)
  for (const f of findings) {
    console.log(`${f.outcome.padEnd(12)}  ${f.step}`)
    console.log(
      `              expected ${f.expected.join(' + ')} · called ${f.called.join(' -> ') || 'NOTHING'}`,
    )
    for (const line of f.facts) console.log(`              ${line}`)
  }

  const called = new Set(turns.flatMap((t) => t.calls.map((c) => c.name)))
  console.log(
    `\nof the five: ${TARGETS.filter((t) => called.has(t)).join(', ') || 'none'} were called; ` +
      `${TARGETS.filter((t) => !called.has(t)).join(', ') || 'none'} still never have been`,
  )

  console.log('\nTurn timings')
  for (const t of turns) {
    console.log(
      `  turn ${t.label}  ${seconds(t.ms).padStart(6)}  ${t.calls.length} call(s)  ` +
        `first thought ${describeFirst(t.firstThinkingMs).padStart(6)}  ` +
        `first token ${describeFirst(t.firstTextMs).padStart(6)}  ` +
        `first tool ${describeFirst(t.firstToolMs).padStart(6)}  "${t.instruction}"`,
    )
  }

  const rejected = turns.flatMap((t) =>
    t.calls.filter((c) => !c.ok).map((c) => `turn ${t.label}: ${c.name} — ${c.summary}`),
  )
  console.log(
    rejected.length === 0
      ? '\nthe reducer accepted every call'
      : `\nthe reducer REFUSED ${rejected.length} call(s):\n  ${rejected.join('\n  ')}`,
  )

  const artifact = join(USER_DATA, 'probe-untouched-tools.json')
  writeFileSync(
    artifact,
    `${JSON.stringify(
      {
        run: RUN,
        ranAt: new Date().toISOString(),
        dataSource: process.env.FINSPACE_DATA,
        address: chosen.address,
        addressOrigin: chosen.origin,
        walk: ROUTE,
        phrasing: PHRASING ?? null,
        turns,
        desks,
        findings,
        toolsReached: [...called],
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
  console.log(`\nmachine-readable run written to ${artifact}`)

  // Every finding here is a fact about a live model turn, not a contract. A
  // non-zero exit on one would say "the model is broken", which this probe is
  // deliberately not in a position to claim — the report is the deliverable, so
  // only a turn that never answered fails the process.
  process.exitCode = turns.every((t) => t.ok) ? 0 : 1
}

async function shutdown(): Promise<void> {
  const { disposeAgent } = await import('../src/main/ipc/agent')
  const { disposeAccount } = await import('../src/main/ipc/account')
  const { disposeMarket } = await import('../src/main/ipc/market')
  disposeAgent()
  disposeAccount()
  disposeMarket()
}

try {
  await main()
} catch (error) {
  console.error('\nthe probe itself failed:', error)
  process.exitCode = 1
} finally {
  await shutdown()
}
