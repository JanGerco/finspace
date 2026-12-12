// The Definition of Done, walked in order, against the live venue and the live model.
//
//   npm run e2e:live
//
// Everything in this repo is verified by test or in fragments. This is the one
// thing that runs the thirteen steps of the Definition of Done consecutively,
// on one desk, with real Hyperliquid data and real agent turns — which is the
// only way to find the failures that only appear in sequence.
//
// WHAT IS REAL: the IPC handlers (`registerIpcHandlers`), the provider hub
// against live Hyperliquid, the subscription registry, the workspace reducer,
// the on-disk workspace store, and `runTurn` driving an actual model. Nothing
// under test is stubbed — a mock here would defeat the entire exercise.
//
// WHAT IS NOT: the Electron shell (see `electron-stub.ts`) and the screen.
// There is no GUI driver and no pointer in this process, so the steps that are
// about SEEING and DRAGGING are reported NOT-VERIFIABLE, with whatever state
// assertions could be made recorded beside them. Read those rows as "nobody has
// looked at this", not as a soft pass.
//
// COST: three model turns, ~10s each, on your Claude subscription. It
// does not loop and it does not retry a turn.

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { FakeWebContents, invoke, registeredChannels } from './electron-stub'
import { Report, seconds, type TurnRecord } from './report'
import { chooseAddress } from './address'
import { describeDifference, differences } from './compare'
import { reportActiveWork } from './handles'
import { deadline } from './deadline'

import { IPC } from '../src/shared/ipc-channels'
import type { AccountState } from '../src/shared/models/account'
import type { FeedState } from '../src/shared/models/feed'
import type { AgentEvent, AgentSendResult } from '../src/shared/agent-events'
import type { FinSpaceWorkspaceRecord, FinSpaceWorkspaceSummary } from '../src/preload/api-types'
import {
  createDefaultWorkspace,
  deserializeWorkspace,
  describeWindow,
  fitsGrid,
  forkWorkspace,
  GRID_VIEWPORT_ROWS,
  isOverlapFree,
  MIN_WINDOW_SIZE,
  resolveWindowContext,
  toSerializable,
  type FinancialWindow,
  type Workspace,
} from '../src/shared/workspace'

/* ─────────────────────────────────────────────────────── run configuration */

// Live, unless you deliberately say otherwise. Set here rather than in
// the npm script because there is no cross-platform way to put `FOO=bar` in
// front of a command on Windows, and this harness has to run where the app
// does. `resolveDataSource` reads it when `registerMarketHandlers` runs.
process.env.FINSPACE_DATA ??= 'live'

// A scratch profile. Steps 11–13 write and re-read a workspace under
// `userData`, and doing that in the developer's real profile would leave a test
// desk in their saved-workspaces rail and overwrite their last-open id.
const USER_DATA =
  process.env.FINSPACE_USERDATA ?? join(tmpdir(), 'finspace-e2e', `run-${Date.now()}`)
process.env.FINSPACE_USERDATA = USER_DATA
mkdirSync(USER_DATA, { recursive: true })

/** A turn past this is not slow, it is stuck. Generous on purpose: the number
 *  this run cares about is measured, not enforced. */
const TURN_TIMEOUT_MS = 180_000

/** How long to wait for the first live account push. The account key is POLLED,
 *  not streamed, and the registry's first read is immediate. */
const ACCOUNT_TIMEOUT_MS = 30_000

const report = new Report()

/* ───────────────────────────────────────────────────────────────── helpers */

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function isAccountState(value: unknown): value is AccountState {
  return typeof value === 'object' && value !== null && 'summary' in value && 'positions' in value
}

/** Read an address through the real ACCOUNT_GET_SUMMARY handler. Null means the
 *  handler answered with a structured failure rather than a state. */
function readAccount(sender: FakeWebContents) {
  return async (address: string): Promise<AccountState | null> => {
    const result = await invoke<unknown>(IPC.ACCOUNT_GET_SUMMARY, sender, address)
    return isAccountState(result) ? result : null
  }
}

async function waitForAccountFeed(
  sender: FakeWebContents,
  timeoutMs: number,
): Promise<FeedState<'account'> | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const pushes = sender.received(IPC.ACCOUNT_UPDATE) as FeedState<'account'>[]
    const live = pushes.find((s) => s.status === 'live' && s.data !== null)
    if (live) return live
    // A non-retryable failure is terminal: waiting out the clock on it just
    // makes the report slower without making it more certain.
    const dead = pushes.find((s) => s.status === 'error' && s.error?.retryable === false)
    if (dead) return dead
    await sleep(200)
  }
  return null
}

/** One user instruction, through the real AGENT_SEND handler, timed.
 *
 *  The events the handler streams back are the same ones the renderer consumes,
 *  so the workspace this returns is the one the UI would be holding — not a
 *  value read out of the loop's internals. */
async function runAgentTurn(
  sender: FakeWebContents,
  label: string,
  instruction: string,
  workspace: Workspace,
): Promise<{ workspace: Workspace; record: TurnRecord }> {
  const turnId = `e2e-${label}`
  const before = sender.sent.length

  console.log(`\n  -- turn ${label}: "${instruction}"`)
  const started = Date.now()

  let timedOut = false
  // Cancelled the moment the turn answers. A bare `sleep(TURN_TIMEOUT_MS)` here
  // is what used to keep this process alive for three minutes after the report
  // — see e2e/deadline.ts.
  const turn = deadline<AgentSendResult | null>(TURN_TIMEOUT_MS, async () => {
    timedOut = true
    await invoke(IPC.AGENT_CANCEL, sender)
    return null
  })

  const result = await Promise.race([
    invoke<AgentSendResult>(IPC.AGENT_SEND, sender, { turnId, message: instruction, workspace }),
    turn.reached,
  ])
  turn.cancel()

  const ms = Date.now() - started

  const stamped = sender.sent.slice(before).filter((m) => m.channel === IPC.AGENT_EVENT)
  const events = stamped.map((m) => m.payload as AgentEvent)

  // The gap the user actually stares at. Total duration hides it: a turn that
  // narrates at 2s and finishes at 20s feels nothing like one that is silent
  // for 18s and then does everything at once.
  const firstAt = (type: AgentEvent['type']): number | undefined => {
    const hit = stamped.find((m) => (m.payload as AgentEvent).type === type)
    return hit === undefined ? undefined : hit.at - started
  }
  const firstTextMs = firstAt('text')
  const firstToolMs = firstAt('tool')
  const firstThinkingMs = firstAt('thinking')

  const calls = events
    .filter((e): e is Extract<AgentEvent, { type: 'tool' }> => e.type === 'tool')
    .map((e) => (e.ok ? e.name : `${e.name} !REJECTED`))

  // Split at tool calls, because that is where the agent panel splits: a delta
  // after an action opens a new block. Concatenating everything would report a
  // paragraph that runs two separate utterances together, and then blame the
  // model for a sentence it never wrote.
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

  const record: TurnRecord = {
    label,
    instruction,
    ms,
    calls,
    narration,
    ok: result?.ok === true && !timedOut,
    ...(failure !== undefined ? { error: failure } : {}),
    ...(firstTextMs !== undefined ? { firstTextMs } : {}),
    ...(firstToolMs !== undefined ? { firstToolMs } : {}),
    ...(firstThinkingMs !== undefined ? { firstThinkingMs } : {}),
  }
  report.turn(record)

  console.log(`     ${seconds(ms)} · ${calls.length} tool call(s): ${calls.join(' -> ') || 'none'}`)
  console.log(
    `     first thought ${describeFirst(firstThinkingMs)} · ` +
      `first token ${describeFirst(firstTextMs)} · first tool ${describeFirst(firstToolMs)}`,
  )
  for (const block of narration) console.log(`     "${block.replace(/\s+/g, ' ')}"`)
  if (record.error) console.log(`     error: ${record.error}`)

  return { workspace: applied?.workspace ?? workspace, record }
}

function describeFirst(ms: number | undefined): string {
  return ms === undefined ? 'never' : seconds(ms)
}

/** One line per window: what the desk actually is, with binding resolved. */
function describeDesk(workspace: Workspace): string[] {
  return workspace.windows.map((w) => {
    const resolved = resolveWindowContext(w, workspace)
    const pin =
      w.contextBinding.symbol === 'workspace' ? 'follows' : `pinned ${w.contextBinding.symbol}`
    return (
      `${w.type} "${describeWindow(w, resolved)}" — ${resolved.symbol} (${pin}) · ` +
      `${w.position.w}x${w.position.h} @ ${w.position.x},${w.position.y} · by ${w.createdBy}`
    )
  })
}

/**
 * How much of the desk is above the fold.
 *
 * `GRID_VIEWPORT_ROWS` is what "one screen" means to the layout engine, and
 * `.grid-host` scrolls, so a taller desk is not clipped — it is just mostly not
 * there when you look at it. That distinction matters for step 5: this is
 * the one thing about "an appropriate terminal" that IS measurable headlessly,
 * so it is measured rather than guessed at.
 */
function foldReport(workspace: Workspace): string {
  const rows = workspace.windows.reduce((max, w) => Math.max(max, w.position.y + w.position.h), 0)
  const below = workspace.windows.filter((w) => w.position.y >= GRID_VIEWPORT_ROWS)
  return (
    `desk is ${rows} rows tall against a ${GRID_VIEWPORT_ROWS}-row viewport; ` +
    `${below.length} of ${workspace.windows.length} window(s) start below the fold` +
    (below.length ? ` (${below.map((w) => w.type).join(', ')})` : '')
  )
}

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

/* ──────────────────────────────────────────────────────────────────── run */

async function main(): Promise<void> {
  console.log('FinSpace — Definition of Done, walked live')
  console.log(`  data source : ${process.env.FINSPACE_DATA}`)
  console.log(`  userData    : ${USER_DATA}`)
  console.log('')

  // Imported here, not at the top: `registerMarketHandlers` reads FINSPACE_DATA
  // and the store reads FINSPACE_USERDATA, and an ESM import would have run
  // before the lines above set either.
  const { registerIpcHandlers } = await import('../src/main/ipc/handlers')

  /* ── 1. Open FinSpace ─────────────────────────────────────────────── */

  registerIpcHandlers()
  const renderer = new FakeWebContents(1)

  const source = await invoke<string>(IPC.MARKET_SOURCE, renderer)
  // Push channels are main → renderer; nobody registers a handler for those.
  const PUSH_ONLY = new Set<string>([IPC.MARKET_UPDATE, IPC.ACCOUNT_UPDATE, IPC.AGENT_EVENT])
  const expected = Object.values(IPC).filter((c) => !PUSH_ONLY.has(c))
  const missing = expected.filter((c) => !registeredChannels().includes(c))

  let workspace = createDefaultWorkspace()

  report.step(
    1,
    'Open FinSpace',
    missing.length === 0 && source === 'live' ? 'PASS' : 'FAIL',
    [
      `${registeredChannels().length} IPC channels answered` +
        (missing.length ? `, MISSING ${missing.join(', ')}` : ''),
      `market source reports "${source}"`,
      `boot desk: ${workspace.windows.length} windows — ${workspace.windows.map((w) => w.type).join(', ')}`,
    ],
    'no window is opened and nothing is painted; this is the IPC surface a boot brings up',
  )

  /* ── 2. Enter a Hyperliquid address ───────────────────────────────── */

  const chosen = await chooseAddress(readAccount(renderer))
  if (chosen.origin === 'discovered') {
    report.note(
      `the pinned address had no open positions; substituted ${chosen.address} from the public leaderboard`,
    )
  }

  const accepted = await invoke<unknown>(IPC.ACCOUNT_SET_ADDRESS, renderer, chosen.address)
  // A typo must not cost the user the account they are already watching, so the
  // negative case belongs to this step rather than to a separate one.
  const refused = await invoke<{ error?: string }>(
    IPC.ACCOUNT_SET_ADDRESS,
    renderer,
    'not-an-address',
  )
  const again = await invoke<unknown>(IPC.ACCOUNT_SET_ADDRESS, renderer, chosen.address)

  // The address is APP state, not desk state: main persists it and hands it
  // back at boot, so it survives the window it was pasted into AND every desk
  // opened afterwards. Held in a workspace, it did neither — a desk saved
  // before the paste reopened with no account and took the live one with it.
  const remembered = await invoke<string | null>(IPC.ACCOUNT_GET_ADDRESS, renderer)

  report.step(
    2,
    'Enter a Hyperliquid address',
    accepted === null &&
      refused?.error === 'INVALID_REQUEST' &&
      again === null &&
      remembered === chosen.address
      ? 'PASS'
      : 'FAIL',
    [
      `${chosen.address} (${chosen.origin}) accepted by ACCOUNT_SET_ADDRESS`,
      `a malformed address is refused: ${JSON.stringify(refused)}`,
      `re-setting the same address is idempotent (returned ${JSON.stringify(again)})`,
      `ACCOUNT_GET_ADDRESS returns it for the next boot: ${remembered ?? '<unset>'}`,
      `the desk carries no account of its own: ${JSON.stringify(workspace.context)}`,
    ],
  )

  /* ── 3. See their positions ───────────────────────────────────────── */

  const feed = await waitForAccountFeed(renderer, ACCOUNT_TIMEOUT_MS)
  const positions = feed?.data?.positions ?? []

  // What a positions window must show. A field that is null BY
  // CONTRACT (entry, liquidation) counts as present; missing, unexpectedly
  // null, or NaN does not.
  const REQUIRED = [
    'symbol',
    'side',
    'size',
    'entryPrice',
    'markPrice',
    'unrealizedPnl',
    'leverage',
    'liquidationPrice',
  ] as const
  const NULLABLE = new Set<string>(['entryPrice', 'liquidationPrice'])
  const fieldFaults: string[] = []
  for (const p of positions) {
    const row = p as unknown as Record<string, unknown>
    for (const field of REQUIRED) {
      const value = row[field]
      if (value === undefined) fieldFaults.push(`${p.symbol}.${field} missing`)
      else if (value === null && !NULLABLE.has(field)) fieldFaults.push(`${p.symbol}.${field} null`)
      else if (typeof value === 'number' && !Number.isFinite(value)) {
        fieldFaults.push(`${p.symbol}.${field} is ${String(value)}`)
      }
    }
  }

  report.step(
    3,
    'See their positions',
    feed?.status === 'live' && positions.length > 0 && fieldFaults.length === 0 ? 'PASS' : 'FAIL',
    [
      feed === null
        ? `no ACCOUNT_UPDATE within ${seconds(ACCOUNT_TIMEOUT_MS)}`
        : `ACCOUNT_UPDATE status=${feed.status}` +
          (feed.error ? ` error=${feed.error.message}` : ''),
      `${positions.length} live position(s): ` +
        (positions.map((p) => `${p.symbol} ${p.side} ${p.size}`).join(', ') || 'none'),
      feed?.data
        ? `account value $${feed.data.summary.accountValue.toFixed(2)}, ` +
          `margin used $${feed.data.summary.totalMarginUsed.toFixed(2)}`
        : 'no summary',
      fieldFaults.length === 0
        ? `every required field present on every position (${REQUIRED.join(', ')})`
        : `required field faults: ${fieldFaults.join('; ')}`,
    ],
    'the numbers reached the renderer boundary; nobody has seen them rendered',
  )

  /* ── 4. "I'm trading BTC perps. Build me a useful workspace." ─────── */

  const before4 = workspace
  const turn1 = await runAgentTurn(
    renderer,
    '1',
    "I'm trading BTC perps. Build me a useful workspace.",
    workspace,
  )
  workspace = turn1.workspace

  report.step(
    4,
    'Say: "I\'m trading BTC perps. Build me a useful workspace."',
    turn1.record.ok && workspace !== before4 ? 'PASS' : 'FAIL',
    [
      `turn completed in ${seconds(turn1.record.ms)}`,
      `tool calls: ${turn1.record.calls.join(' -> ') || 'none'}`,
      `desk went from ${before4.windows.length} to ${workspace.windows.length} windows; ` +
        `active symbol ${workspace.context.symbol}`,
      ...describeDesk(workspace).map((l) => `  ${l}`),
    ],
    turn1.record.error,
  )

  /* ── 5. Watch FinSpace create an appropriate terminal ─────────────── */

  const problems5 = layoutProblems(workspace)
  const agentBuilt = workspace.windows.filter((w) => w.createdBy === 'agent').length
  report.step(
    5,
    'Watch FinSpace create an appropriate terminal',
    'NOT-VERIFIABLE',
    [
      `${workspace.windows.length} windows, ${agentBuilt} created by the agent`,
      problems5.length === 0
        ? 'layout is overlap-free, inside the grid, and no window is below its minimum size'
        : `layout problems: ${problems5.join('; ')}`,
      `types on the desk: ${[...new Set(workspace.windows.map((w) => w.type))].join(', ')}`,
      foldReport(workspace),
    ],
    'whether the desk LOOKS right, and whether it is the right desk for BTC perps, ' +
      'needs a human at the screen — there is no GUI driver here',
  )

  /* ── 6. "Compare ETH." ────────────────────────────────────────────── */

  const before6 = workspace
  const turn2 = await runAgentTurn(renderer, '2', 'Compare ETH.', workspace)
  workspace = turn2.workspace

  report.step(
    6,
    'Say: "Compare ETH."',
    turn2.record.ok ? 'PASS' : 'FAIL',
    [
      `turn completed in ${seconds(turn2.record.ms)}`,
      `tool calls: ${turn2.record.calls.join(' -> ') || 'none'}`,
    ],
    turn2.record.error,
  )

  /* ── 7. See the workspace adapt ───────────────────────────────────── */

  const diff7 = differences(before6, workspace).filter((d) => !d.path.endsWith('updatedAt'))
  const ethOnScreen = workspace.windows.filter(
    (w) => resolveWindowContext(w, workspace).symbol === 'ETH',
  )
  const btcOnScreen = workspace.windows.filter(
    (w) => resolveWindowContext(w, workspace).symbol === 'BTC',
  )
  const problems7 = layoutProblems(workspace)

  report.step(
    7,
    'See the workspace adapt',
    diff7.length > 0 && ethOnScreen.length > 0 && problems7.length === 0 ? 'PASS' : 'FAIL',
    [
      `${diff7.length} state change(s) beyond the timestamp`,
      `${ethOnScreen.length} window(s) now resolve to ETH; ${btcOnScreen.length} still resolve to BTC`,
      problems7.length === 0 ? 'layout still clean' : `layout problems: ${problems7.join('; ')}`,
      foldReport(workspace),
      ...describeDesk(workspace).map((l) => `  ${l}`),
    ],
    'the state adapted and is internally consistent; that the adaptation is legible ' +
      'on screen is not verifiable headlessly',
  )

  /* ── 8. "Keep BTC fixed and switch the rest to SOL." ──────────────── */

  const turn3 = await runAgentTurn(
    renderer,
    '3',
    'Keep BTC fixed and switch the rest to SOL.',
    workspace,
  )
  workspace = turn3.workspace

  report.step(
    8,
    'Say: "Keep BTC fixed and switch the rest to SOL."',
    turn3.record.ok ? 'PASS' : 'FAIL',
    [
      `turn completed in ${seconds(turn3.record.ms)}`,
      `tool calls: ${turn3.record.calls.join(' -> ') || 'none'}`,
    ],
    turn3.record.error,
  )

  /* ── 9. See context binding behave correctly ──────────────────────── */

  const pinnedBtc = workspace.windows.filter((w) => w.contextBinding.symbol === 'BTC')
  const following = workspace.windows.filter((w) => w.contextBinding.symbol === 'workspace')
  const otherPins = workspace.windows.filter(
    (w) => w.contextBinding.symbol !== 'workspace' && w.contextBinding.symbol !== 'BTC',
  )
  const strayFollowers = following.filter((w) => resolveWindowContext(w, workspace).symbol !== 'SOL')
  const strayPins = pinnedBtc.filter((w) => resolveWindowContext(w, workspace).symbol !== 'BTC')

  const bindingOk =
    workspace.context.symbol === 'SOL' &&
    pinnedBtc.length > 0 &&
    strayFollowers.length === 0 &&
    strayPins.length === 0 &&
    otherPins.length === 0

  report.step(
    9,
    'See context binding behave correctly',
    bindingOk ? 'PASS' : 'FAIL',
    [
      `workspace active symbol: ${workspace.context.symbol}`,
      `${pinnedBtc.length} window(s) pinned to BTC, all resolving BTC: ${strayPins.length === 0}`,
      `${following.length} window(s) follow the workspace, all resolving SOL: ${strayFollowers.length === 0}`,
      otherPins.length > 0
        ? `pinned to a third symbol: ${otherPins.map((w) => `${w.type}->${w.contextBinding.symbol}`).join(', ')}`
        : 'no window is pinned to a third symbol',
      ...describeDesk(workspace).map((l) => `  ${l}`),
    ],
  )

  /* ── 10. Drag and resize windows manually ─────────────────────────── */

  report.step(
    10,
    'Drag and resize windows manually',
    'NOT-VERIFIABLE',
    [
      'no pointer exists in this process; the drag path starts at react-grid-layout’s ' +
        '`onDragStop`/`onResizeStop` in the renderer',
      'the reducer half (moveWindow/resizeWindow, minimum sizes, overlap resolution) is ' +
        'covered by the unit suite — not by this run',
    ],
    'a human has to drag a window and watch it stay where it was put',
  )

  /* ── 11. Save the workspace ───────────────────────────────────────── */

  // What "Save desk" means in the app: fork to a new identity, then persist.
  const saved = forkWorkspace(workspace, { name: 'E2E — Definition of Done' })
  const summary = await invoke<FinSpaceWorkspaceSummary | null>(IPC.WORKSPACE_SAVE, renderer, {
    id: saved.id,
    name: saved.name,
    workspace: toSerializable(saved),
  })
  await invoke(IPC.WORKSPACE_SET_LAST, renderer, saved.id)

  report.step(
    11,
    'Save the workspace',
    summary?.id === saved.id ? 'PASS' : 'FAIL',
    [
      `WORKSPACE_SAVE returned ${JSON.stringify(summary)}`,
      `${saved.windows.length} windows written under ${USER_DATA}`,
      `forked to a new id (${workspace.id} -> ${saved.id}), so a save is a snapshot ` +
        'rather than an overwrite',
    ],
  )

  /* ── 12. Reload the page ──────────────────────────────────────────── */

  // A reload is a NEW renderer: the old webContents is destroyed, which is what
  // releases its feed refs. Everything below runs against the fresh one, so a
  // handler holding per-renderer state would show up here.
  renderer.destroy()
  const reloaded = new FakeWebContents(2)

  const lastId = await invoke<string | null>(IPC.WORKSPACE_GET_LAST, reloaded)
  const list = await invoke<FinSpaceWorkspaceSummary[]>(IPC.WORKSPACE_LIST, reloaded)
  const record = await invoke<FinSpaceWorkspaceRecord | null>(IPC.WORKSPACE_LOAD, reloaded, lastId)

  report.step(
    12,
    'Reload the page',
    lastId === saved.id && list.some((r) => r.id === saved.id) && record !== null ? 'PASS' : 'FAIL',
    [
      `WORKSPACE_GET_LAST -> ${String(lastId)}`,
      `WORKSPACE_LIST -> ${list.length} row(s): ${list.map((r) => `${r.name} (${r.id})`).join(', ')}`,
      `WORKSPACE_LOAD -> ${record ? `envelope v${record.schemaVersion}, "${record.name}"` : 'null'}`,
      'the previous renderer was destroyed first, releasing its market and account refs',
    ],
    'this is the state a reload restores FROM; the app re-mounting and re-subscribing is ' +
      'renderer work and is not exercised here',
  )

  /* ── 13. Restore the workspace ────────────────────────────────────── */

  const restored = record ? deserializeWorkspace(record.workspace) : null
  const diffs = restored?.ok === true ? differences(saved, restored.workspace) : []
  const resolvedBefore = saved.windows.map((w) => resolveWindowContext(w, saved).symbol).join(',')
  const resolvedAfter =
    restored?.ok === true
      ? restored.workspace.windows
          .map((w: FinancialWindow) => resolveWindowContext(w, restored.workspace).symbol)
          .join(',')
      : ''

  report.step(
    13,
    'Restore the workspace',
    restored?.ok === true && diffs.length === 0 && resolvedBefore === resolvedAfter
      ? 'PASS'
      : 'FAIL',
    [
      restored === null
        ? 'nothing to deserialize — step 12 produced no record'
        : restored.ok
          ? `deserializeWorkspace accepted the saved body (${restored.workspace.windows.length} windows)`
          : `deserializeWorkspace REJECTED it: ${restored.message}`,
      diffs.length === 0
        ? 'deep-equal to what was saved, field for field'
        : `${diffs.length} difference(s): ${diffs.slice(0, 6).map(describeDifference).join(' · ')}`,
      `resolved symbols before/after: ${resolvedBefore} / ${resolvedAfter}`,
    ],
  )

  /* ── the wall clock, gathered ─────────────────────────────────────── */

  console.log('\nTurn timings')
  for (const t of report.turns) {
    console.log(
      `  turn ${t.label}  ${seconds(t.ms).padStart(6)}  ${t.calls.length} call(s)  ` +
        `first thought ${describeFirst(t.firstThinkingMs).padStart(6)}  ` +
        `first token ${describeFirst(t.firstTextMs).padStart(6)}  ` +
        `first tool ${describeFirst(t.firstToolMs).padStart(6)}  "${t.instruction}"`,
    )
  }

  console.log(`\n${report.summary()}`)
  if (report.failed.length > 0) {
    console.log('\nFailed steps:')
    for (const s of report.failed) console.log(`  ${s.n}. ${s.title}`)
  }

  const artifact = join(USER_DATA, 'e2e-run.json')
  writeFileSync(
    artifact,
    `${JSON.stringify(
      {
        ranAt: new Date().toISOString(),
        dataSource: process.env.FINSPACE_DATA,
        address: chosen.address,
        addressOrigin: chosen.origin,
        steps: report.steps,
        turns: report.turns,
        notes: report.notes,
        finalDesk: describeDesk(workspace),
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
  console.log(`\nmachine-readable run written to ${artifact}`)

  process.exitCode = report.failed.length > 0 ? 1 : 0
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
  console.error('\nthe harness itself failed:', error)
  process.exitCode = 1
} finally {
  await shutdown()
  // Nothing should still be holding the loop open after disposal. If something
  // is — a socket, an SDK subprocess — say so rather than hanging a CI job.
  // Unref'd, so it only ever fires when something else is keeping node alive.
  const bail = setTimeout(() => {
    console.error('still alive after disposal; forcing exit')
    console.error(reportActiveWork('holding the loop open'))
    process.exit(process.exitCode ?? 0)
  }, 5_000)
  bail.unref()
}
