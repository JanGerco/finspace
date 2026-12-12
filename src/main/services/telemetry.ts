import { appendFile, rename } from 'fs/promises'
import { existsSync, mkdirSync, statSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import { getLogger } from './logger'
import type { DataSource } from '../providers/source'
import type { ReducerOrigin, Workspace } from '@shared/workspace'

/**
 * Local telemetry — an append-only JSONL log under `userData`, and nothing
 * else.
 *
 * WHY THIS EXISTS. FinSpace has no server, no accounts and no users, which
 * means no product decision is falsifiable: there is no way to learn
 * whether a window type is ever created, where a turn spends its seconds, or
 * where someone gives up. This is the smallest thing that makes those
 * questions answerable, and it is deliberately the smallest: one file, one
 * line per event, read by `scripts/read-telemetry.ts`.
 *
 * WHY IT CHANGES NO PRIVACY POSTURE. Nothing here leaves the machine. There is
 * no network call in this module and there must never be one; uploading is a
 * separate, opt-in decision that is explicitly outside this module. The file
 * sits beside the desks the user already saved, in a directory they own, and
 * deleting it costs them nothing.
 *
 * WHAT IT MAY NEVER RECORD — and this is the part that matters:
 *
 *   - no account address, ever
 *   - no prompt text and no model output, ever
 *   - no market data: no price, no size, no PnL
 *   - no file path from outside the app
 *
 * That is not held by care, it is held by construction. `serializeEvent` is
 * the ONLY way a line reaches disk, and it copies exactly the keys named in
 * `EVENT_FIELDS` — a field added to an event type but not to that table is
 * dropped on the floor, and `telemetry.test.ts` asserts the table itself
 * against an independent copy so widening it is a visible, deliberate act.
 * A telemetry module that leaks a wallet address is worse than no telemetry
 * module at all.
 */

const logger = getLogger('telemetry')

/** One line is ~100 bytes, so this is ~10k events — days of heavy use. Two
 *  files at this size is the whole disk budget; see `rotateIfFull`. */
const MAX_BYTES = 1_000_000

/** Payload strings come from closed vocabularies (tool names, window types,
 *  `user`/`agent`, `ReducerOrigin`). The cap is a backstop against a future
 *  caller passing something free-form, not a design assumption. */
const MAX_STRING = 64

/* ------------------------------------------------------------------ events */

/**
 * Every event this app can record. Adding one means adding it here AND in
 * `EVENT_FIELDS` AND in the test's independent table — three deliberate
 * edits, which is the point.
 */
export type TelemetryEvent =
  /** Once per process, written by `initTelemetry`. `version` and `source` are
   *  the two facts that make every later line comparable across builds. */
  | { event: 'app_start'; version: string; source: 'live' | 'fixture' }
  | { event: 'turn_started'; turn: number }
  | {
      event: 'turn_ended'
      turn: number
      outcome: 'ok' | 'error' | 'cancelled'
      /** Wall clock, from the IPC handler's first line to its last. */
      ms: number
      /** The SDK's own account of the same turn. */
      sdkMs: number | null
      /** `ms - sdkMs`: everything that is not the model. This is the number
       *  pre-warming is about — see `warm` in `loop.ts`. */
      overheadMs: number | null
      toolCalls: number
      /** Whether the turn ran on a pre-warmed CLI process. */
      warm: boolean
    }
  /** `noop` is the interesting one: a call the reducer ACCEPTED that changed
   *  nothing. A model claiming a change the desk never made is exactly that
   *  shape, and it is invisible in any count that only splits ok from rejected.
   *
   *  `origin` is who turned the key — the same three-member `ReducerOrigin`
   *  the reducer attributes the call to, so this field cannot say one thing
   *  while the desk records another. It is the whole of "who built this": without
   *  it a log of tool calls cannot tell whether a desk was built by the
   *  palette, by the agent, or by both.
   *
   *  A closed enum of three words, deliberately: it is not "who the user is",
   *  it carries no id, and widening it to anything free-form would be a
   *  privacy change, not a schema one. */
  | {
      event: 'tool_call'
      tool: string
      outcome: 'ok' | 'noop' | 'rejected'
      origin: ReducerOrigin
    }
  | { event: 'window_created'; windowType: string; by: 'user' | 'agent' }
  | { event: 'window_removed'; windowType: string; by: 'user' | 'agent' }
  /** WHICH field moved, not what it moved to. A timeframe is a UI preference
   *  and is recorded; a symbol is what someone trades and is not. */
  | { event: 'context_changed'; field: 'symbol' | 'venue' | 'timeframe'; by: 'user' | 'agent' }
  | { event: 'feed_error'; kind: string }
  /** How long pre-warming a CLI process took, and whether it worked. Without
   *  this, a warm spare that quietly stopped warming looks like a slow model. */
  | { event: 'session_warm'; ms: number; ok: boolean }

export type TelemetryEventName = TelemetryEvent['event']

/**
 * The allowlist. Keys not named here never reach disk, whatever the caller
 * passed.
 *
 * Read this table as the privacy contract in full: there is no key for an
 * address, none for a price, none for an instruction, and none for a path.
 * The absence is the guarantee.
 */
export const EVENT_FIELDS: Record<TelemetryEventName, readonly string[]> = {
  app_start: ['version', 'source'],
  turn_started: ['turn'],
  turn_ended: ['turn', 'outcome', 'ms', 'sdkMs', 'overheadMs', 'toolCalls', 'warm'],
  tool_call: ['tool', 'outcome', 'origin'],
  window_created: ['windowType', 'by'],
  window_removed: ['windowType', 'by'],
  context_changed: ['field', 'by'],
  feed_error: ['kind'],
  session_warm: ['ms', 'ok'],
}

/** Anything that looks like an on-chain address, however it got here. The
 *  allowlist already makes this unreachable; it is the second lock, because
 *  the cost of being wrong once is a wallet address on the user's disk in a
 *  file they did not know existed. */
const ADDRESS_LIKE = /0x[0-9a-fA-F]{6,}/

/**
 * One line of JSONL, or `null` for an event whose name is not in the table.
 *
 * Exported for the test, which is the only other caller: the point of a
 * privacy test is to assert against the bytes that would actually be written,
 * not against an idea of them.
 */
export function serializeEvent(seq: number, at: string, event: TelemetryEvent): string | null {
  // Typed as possibly absent on purpose: this is the one function standing
  // between a payload and the disk, and it should survive an event name that
  // the type system was not consulted about.
  const allowed: readonly string[] | undefined = EVENT_FIELDS[event.event]
  if (allowed === undefined) return null

  const line: Record<string, unknown> = { seq, at, event: event.event }
  const source = event as unknown as Record<string, unknown>

  for (const key of allowed) {
    const value = source[key]
    if (value === undefined) continue
    if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
      line[key] = value
      continue
    }
    if (typeof value === 'string') {
      line[key] = ADDRESS_LIKE.test(value) ? '[redacted]' : value.slice(0, MAX_STRING)
      continue
    }
    // An object or an array in a payload is a category error — every field in
    // this log is one scalar fact. Dropping it is safer than flattening it,
    // because flattening is how the thing you did not mean to write gets
    // written.
  }
  return JSON.stringify(line)
}

/* ------------------------------------------------------------------- state */

interface TelemetryState {
  path: string
  seq: number
  bytes: number
  writes: Promise<void>
  failed: boolean
  now: () => string
}

let state: TelemetryState | null = null

export interface TelemetryOptions {
  /** Which venue this run is talking to. Required, and not defaulted here:
   *  `providers/source.ts` is the one place in the app allowed to decide that,
   *  and importing it for a default would pull the whole provider graph into
   *  a module that writes text to a file. */
  source: DataSource
  /** Defaults to the Electron `userData` directory. Tests and the headless
   *  harness pass their own. */
  dir?: string
  version?: string
  now?: () => string
}

/** The file name, exported so `scripts/read-telemetry.ts` cannot drift from it. */
export const TELEMETRY_FILE = 'telemetry.jsonl'

/**
 * `app.getPath` and `app.getVersion` are Electron's, and this module also
 * loads under `e2e/electron-stub.ts`, which supplies the first and not the
 * second. Guarding here rather than at each call site keeps the harness's
 * substitution invisible to everything else — and a missing version is a
 * value, not a crash.
 */
function appVersion(): string {
  const getVersion = (app as Partial<typeof app>).getVersion
  return typeof getVersion === 'function' ? getVersion.call(app) : 'headless'
}

/**
 * Start recording. Idempotent for the app, which calls it once as the agent
 * handlers register; passing an explicit `dir` re-points the log, which is how
 * a test gets one file per case.
 *
 * The first line of every file is `app_start`, so a reader can tell one run
 * from the next without a session id — and `seq` restarting at 1 is the same
 * signal read a second way.
 */
export function initTelemetry(options: TelemetryOptions): void {
  if (state !== null && options.dir === undefined) return

  const dir = options.dir ?? app.getPath('userData')
  const path = join(dir, TELEMETRY_FILE)

  try {
    mkdirSync(dir, { recursive: true })
  } catch (err) {
    // No directory means no telemetry, and that is all it means. The app runs.
    logger.warn(`telemetry disabled — cannot create ${dir}: ${err}`)
    state = null
    return
  }

  state = {
    path,
    seq: 0,
    bytes: existsSync(path) ? statSync(path).size : 0,
    writes: Promise.resolve(),
    failed: false,
    now: options.now ?? (() => new Date().toISOString()),
  }

  record({
    event: 'app_start',
    version: options.version ?? appVersion(),
    source: options.source,
  })
}

/** Where the log is, for a report or a script. Null before `initTelemetry`. */
export function telemetryPath(): string | null {
  return state?.path ?? null
}

/**
 * Record one event. Never throws, never blocks, never awaits: a turn must not
 * be able to fail because a log line could not be written.
 *
 * Writes are chained rather than fired in parallel, because two `appendFile`
 * calls in flight on one file can interleave a partial line and JSONL that
 * does not parse is worse than JSONL that is late.
 */
export function record(event: TelemetryEvent): void {
  const current = state
  if (current === null || current.failed) return

  current.seq += 1
  const line = serializeEvent(current.seq, current.now(), event)
  if (line === null) return

  const bytes = Buffer.byteLength(line) + 1
  current.writes = current.writes
    .then(async () => {
      await rotateIfFull(current, bytes)
      await appendFile(current.path, `${line}\n`, 'utf8')
      current.bytes += bytes
    })
    .catch((err: unknown) => {
      // Once, then stop. A disk that refuses one write refuses the next
      // hundred, and a log about not being able to log is noise.
      current.failed = true
      logger.warn(`telemetry disabled after a failed write: ${err}`)
    })
}

/**
 * One previous file kept, then dropped. A session long enough to fill 1 MB is
 * a session whose first hour has stopped being the interesting part, and two
 * bounded files is the whole point: a machine left running for a week cannot
 * fill a disk with this.
 */
async function rotateIfFull(current: TelemetryState, incoming: number): Promise<void> {
  if (current.bytes + incoming <= MAX_BYTES) return
  try {
    await rename(current.path, `${current.path}.1`)
    current.bytes = 0
  } catch (err) {
    logger.warn(`telemetry rotation failed, continuing on one file: ${err}`)
    // Deliberately not disabling: an unrotatable file is still a readable one,
    // and the cap is a courtesy, not an invariant.
    current.bytes = 0
  }
}

/**
 * Wait for everything recorded so far to be on disk.
 *
 * The app never needs this — the writes drain on their own. A test does, and
 * so does anything that reads the file it just wrote.
 */
export async function flushTelemetry(): Promise<void> {
  await state?.writes
}

/* ------------------------------------------------- observing a desk change */

/**
 * Record what changed between two versions of one desk.
 *
 * Used from both sides of the only two vantage points main has. Inside a turn,
 * `loop.ts` calls it per tool call with `by: 'agent'`, which is the only way to
 * see that `arrange_workspace` removed a window rather than moved one. Between
 * turns, `ipc/agent.ts` calls it with `by: 'user'` on the desk the renderer
 * sends up, which is the only way main learns about a human's drag at all.
 *
 * The gap that leaves is real and is not worth closing from here: a window a
 * user creates and removes without ever sending an instruction is invisible,
 * because main never sees that desk. Closing it means an IPC channel, and
 * telemetry adds none.
 *
 * Two desks with different ids are two desks, not a diff — the user loaded
 * another one, and every window would otherwise read as removed-then-created.
 */
export function recordWorkspaceDelta(
  before: Workspace,
  after: Workspace,
  by: 'user' | 'agent',
): void {
  if (before.id !== after.id) return

  const had = new Map(before.windows.map((w) => [w.id, w]))
  const has = new Map(after.windows.map((w) => [w.id, w]))

  for (const [id, window] of has) {
    if (!had.has(id)) record({ event: 'window_created', windowType: window.type, by })
  }
  for (const [id, window] of had) {
    if (!has.has(id)) record({ event: 'window_removed', windowType: window.type, by })
  }

  for (const field of ['symbol', 'venue', 'timeframe'] as const) {
    if (before.context[field] !== after.context[field]) {
      record({ event: 'context_changed', field, by })
    }
  }
}

/**
 * A feed that failed, by kind — `stale`, `disconnected`, whatever the caller
 * names it, never the venue's message and never the symbol.
 *
 * NOT WIRED UP. The only honest call sites are in `src/main/ipc/market.ts` and
 * the provider hub, and neither calls it yet. It is defined, tested and
 * exported so that wiring it up is one line to add rather than a design to
 * make.
 */
export function recordFeedError(kind: string): void {
  record({ event: 'feed_error', kind })
}
