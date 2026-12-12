// The agent turn loop, running on the user's Claude Code subscription.
//
// FinSpace does NOT hold an Anthropic API key. @anthropic-ai/claude-agent-sdk
// spawns the Claude Code CLI, which authenticates with the login the user
// already has, so there is no secret for this app to store, encrypt or leak.
//
// Three structural points worth keeping:
//
//  1. The workspace tools are exposed as an in-process MCP server whose
//     handlers call `applyToolCall` from `@shared/workspace` — the SAME reducer
//     the renderer uses for human drags. This file holds no workspace logic, so
//     one reducer for both hands keeps holding across the process boundary.
//
//  2. `tools: []` removes every built-in Claude Code tool. A trading terminal
//     has no business carrying Bash, Read, Write or WebFetch, and the safest
//     way to be sure is for them not to exist in the model's context at all.
//
//  3. A turn runs on a CLI process that was spawned BEFORE the user pressed
//     enter, and each process still serves exactly one turn. See "pre-warming"
//     below — it is the reason this file grew.

import { createSdkMcpServer, query, startup, tool } from '@anthropic-ai/claude-agent-sdk'
import type { Options, Query, SdkMcpToolDefinition, WarmQuery } from '@anthropic-ai/claude-agent-sdk'
import { applyToolCall, TOOL_ARG_SCHEMAS, TOOL_NAMES, workspaceToolDefinitions } from '@shared/workspace'
import type { ReducerOrigin, ToolName, ToolResult, Workspace } from '@shared/workspace'
import type { AgentEventBody } from '@shared/agent-events'
import { getLogger } from '../services/logger'
import { record, recordWorkspaceDelta } from '../services/telemetry'
import { buildSystemPrompt } from './systemPrompt'

const logger = getLogger('agent-loop')

/** The MCP server name. It becomes the `mcp__finspace__*` tool prefix. */
const SERVER = 'finspace'

/** A turn wanting more rounds than this is looping, not working. */
const MAX_TURNS = 12

/**
 * Every tool call this file makes is the model's, by definition — this file
 * IS the agent turn. The constant exists so the reducer's attribution and the
 * telemetry line are one value rather than two literals that drift.
 *
 * The other two origins never pass through here. `'user'` is a hand on the
 * grid and `'command'` is the palette, and both apply their tool calls in the
 * RENDERER (`workspaceStore.applyCommandCall`), which has no way to write
 * telemetry: this log is main-side only and there is no IPC channel carrying
 * events up. So `origin` is honest about what main can see and is not yet the
 * whole answer to "palette, agent, or both" — see `docs/KNOWN-ISSUES.md` 12.
 */
const TURN_ORIGIN: ReducerOrigin = 'agent'

/** The SDK's effort levels, narrowed here so an env override cannot smuggle in
 *  a string the SDK will reject at request time. */
const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
type Effort = (typeof EFFORT_LEVELS)[number]

/**
 * The SDK defaults to 'high' — deep reasoning — and we were paying for it on
 * every turn without ever having measured whether this workload wants it.
 * Choosing windows and calling tools is not a deep-reasoning task.
 *
 * Measured over fifty-six live end-to-end runs: the whole
 * three-instruction journey runs 41.0s at 'high', 37.7s at 'medium' and 32.8s
 * at 'low', and step 9 held 10/10 at 'low' with the turn-2 and turn-3 tool-call
 * sequences INVARIANT across all ten. 'high' is the level that varied — one run
 * in five closed turn 3 with a redundant `get_workspace_state`. Less reasoning
 * bought a faster turn AND a more repeatable one, which is not the trade anyone
 * expected to find.
 *
 * What it costs is narration, not correctness, and the cost is real: at 'low'
 * the model emits no reasoning summary at all on turns 1 and 2, so the first
 * WORD lands at ~9.5s instead of ~2.1s. The first tool call still lands at
 * 3.0s — the desk starts moving as early as it ever did — so what changed is
 * whether the agent talks while it works, not how fast it works. That
 * judgement is a human's; `FINSPACE_AGENT_EFFORT` is how they act on it.
 */
const DEFAULT_EFFORT: Effort = 'low'

/**
 * Overrides, for measuring — not for configuring a user's install. The live
 * harness sets these to walk the definition of done under one configuration at a time, which is
 * the only way to compare two of them without editing this file between runs.
 * An unrecognised value falls back rather than throwing: a mistyped env var
 * should not take the agent down.
 */
function resolveEffort(): Effort {
  const raw = process.env.FINSPACE_AGENT_EFFORT
  return EFFORT_LEVELS.find((level) => level === raw) ?? DEFAULT_EFFORT
}

/** Undefined means "whatever the user's Claude Code is configured to use",
 *  which is the right default for an app that runs on their subscription. */
function resolveModel(): string | undefined {
  const raw = process.env.FINSPACE_AGENT_MODEL?.trim()
  return raw ? raw : undefined
}

/** `FINSPACE_AGENT_WARM=0` turns pre-warming off and puts the spawn back in
 *  front of the user, which is how the before-and-after of pre-warming was
 *  measured — and the escape hatch if a machine ever objects to the idle
 *  process. */
function warmEnabled(): boolean {
  const raw = process.env.FINSPACE_AGENT_WARM?.trim().toLowerCase()
  return raw !== '0' && raw !== 'off' && raw !== 'false'
}

/**
 * How long an unused spare is allowed to sit before it is closed.
 *
 * It is not free: it is a CLI process holding memory for a user who may have
 * walked away. Fifteen minutes keeps it through a working session and drops it
 * over lunch. Nothing re-warms on a timer — the next turn simply runs cold and
 * warms the one after it, so an idle app converges to zero processes instead
 * of respawning one forever.
 */
const SPARE_TTL_MS = 15 * 60_000

export interface RunTurnParams {
  message: string
  workspace: Workspace
  accountConnected: boolean
  emit: (event: AgentEventBody) => void
  signal?: AbortSignal
}

export interface RunTurnOutcome {
  workspace: Workspace
  results: ToolResult[]
  /** The SDK's own duration for this turn, or null if the turn never reached a
   *  result. Subtracting it from the caller's wall clock is what isolates the
   *  part of a turn that is not the model. */
  sdkMs: number | null
  /** Whether this turn ran on a process that already existed. */
  warm: boolean
}

/** Strip the MCP namespace so the UI shows `create_window`, not the wire name. */
export function bareToolName(name: string): string {
  return name.replace(`mcp__${SERVER}__`, '')
}

/* ------------------------------------------------------------- the turn slot */

/**
 * The mutable state one turn writes into.
 *
 * It exists because of pre-warming. The MCP tool handlers close over their
 * state, and a pre-warmed process has its handlers built minutes before the
 * turn they will serve — so they cannot close over a workspace that does not
 * exist yet. They close over this instead, and the turn fills it in.
 *
 * `open` is the guard that makes that safe: a tool call arriving from a
 * session whose turn has already ended must not be allowed to mutate the desk
 * the next turn started from. It is not reachable today, and it is exactly the
 * class of bug a long-lived process introduces, so it is refused rather than
 * assumed away.
 */
interface TurnSlot {
  open: boolean
  workspace: Workspace
  results: ToolResult[]
  /** Everything the turn sends the renderer goes through here, so `emitted`
   *  answers one question honestly: has the user seen anything yet? */
  emit: (event: AgentEventBody) => void
  emitted: number
}

function idleSlot(): TurnSlot {
  return { open: false, workspace: undefined as unknown as Workspace, results: [], emit: () => {}, emitted: 0 }
}

/** The tools that change nothing, and therefore the ones for which "the desk is
 *  unchanged" is success rather than a silent miss. Both are reads: one asks
 *  what is on the desk, the other what the venue lists. */
const READ_ONLY: readonly ToolName[] = ['get_workspace_state', 'list_symbols']

/** Everything but the timestamp. `updatedAt` is stamped by every mutating
 *  reducer path whether or not anything moved, so it cannot be part of the
 *  comparison that decides whether anything moved. */
function deskShape(workspace: Workspace): string {
  return JSON.stringify({
    name: workspace.name,
    context: workspace.context,
    windows: workspace.windows,
  })
}

/**
 * Succeeded, changed nothing, or was refused.
 *
 * The middle one is why this exists. A call the reducer ACCEPTS can leave the
 * desk exactly as it was — the model reports that it enlarged the chart, the
 * error path never fires because there is no error, and every
 * count that splits only ok from rejected records a success. A no-op rate is
 * the number that would have caught it.
 */
function classifyCall(name: ToolName, result: ToolResult, before: Workspace, after: Workspace): 'ok' | 'noop' | 'rejected' {
  if (!result.ok) return 'rejected'
  if (READ_ONLY.includes(name)) return 'ok'
  return deskShape(before) === deskShape(after) ? 'noop' : 'ok'
}

/* ---------------------------------------------------------------- sessions */

/**
 * One CLI process, ready to serve one turn.
 *
 * PRE-WARMING, AND WHY IT IS NOT SESSION REUSE. Measured, ~2.0 to 2.3 seconds
 * of every turn is `query()` spawning a fresh Claude Code CLI — the cheapest
 * second left on the table. The obvious fix is to
 * hold one session open across turns — and it is the wrong one here, because
 * the SDK's streaming-input mode keeps the CONVERSATION as well as the
 * process, and this app deliberately starts every turn with no memory. There
 * is no control request in the pinned SDK that clears a session's history
 * while keeping its process.
 *
 * So the process moves off the critical path instead of being shared. The SDK
 * has a first-class handle for exactly this: `startup()` spawns the CLI and
 * completes its initialize handshake, and the `WarmQuery` it returns accepts
 * one prompt — after which the process exits, as it does today. Each turn
 * still gets a private process with an empty transcript; the spawn just
 * happened while the user was typing.
 *
 * The four things this must not break, and where each is held:
 *
 *   - cancel must not wedge the next turn — a spare serves one turn, so a
 *     cancelled turn takes its whole process with it and `warmNextSpare`
 *     starts a clean one.
 *   - quitting must not orphan a process — `disposeAgentSessions`, called from
 *     `ipc/agent.ts` on `will-quit`.
 *   - a dead session must be detected, not retried into a hang — `runTurn`
 *     falls back to a cold spawn when a spare fails before the turn has
 *     produced anything.
 *   - failing to reuse must degrade, not fail the turn — every path that
 *     cannot get a spare simply calls `query()`, which is what this file did
 *     before.
 */
interface Session {
  slot: TurnSlot
  controller: AbortController
  start: (message: string) => Query
}

interface Spare extends Session {
  fingerprint: string
  close: () => void
  expiry: NodeJS.Timeout
}

let spare: Spare | null = null
let warming: Promise<void> | null = null
/**
 * Set by `disposeAgentSessions`, cleared only when a turn begins.
 *
 * The asymmetry is the point. Disposal has to outlast the turn that is in
 * flight when it happens, or that turn's own `finally` would warm the orphan
 * `will-quit` just asked us not to leave. Nothing else can clear it, because
 * after `will-quit` there are no more turns — and a process that is somehow
 * still alive and being asked for a turn is a process that should serve it.
 */
let warmingSuspended = false

/**
 * What makes two sessions interchangeable. A spare was built with a system
 * prompt, an effort level and a model baked in; if any of them has changed
 * since, the process is the wrong process and using it would silently serve a
 * turn under yesterday's configuration — the connected-account line in the
 * system prompt being the one a user could actually notice.
 */
function fingerprintOf(accountConnected: boolean): string {
  return `${accountConnected}|${resolveEffort()}|${resolveModel() ?? ''}`
}

function buildOptions(slot: TurnSlot, accountConnected: boolean, controller: AbortController): Options {
  const descriptions = new Map(workspaceToolDefinitions().map((d) => [d.name, d.description]))

  const tools = TOOL_NAMES.map((name: ToolName) =>
    tool(
      name,
      descriptions.get(name) ?? name,
      // The same zod schemas that validate the call inside the reducer, so the
      // model's contract cannot drift from what the reducer will accept.
      TOOL_ARG_SCHEMAS[name].shape,
      async (args: unknown) => {
        if (!slot.open) {
          // See TurnSlot.open. Refused as a RESULT, not thrown, for the same
          // reason every other failure is.
          return {
            content: [{ type: 'text' as const, text: '{"ok":false,"error":"TURN_CLOSED"}' }],
            isError: true,
          }
        }

        const before = slot.workspace
        // ONE origin, handed to the reducer and written to the log, so the
        // two can never disagree about who turned the key. Passing it
        // explicitly rather than letting the reducer default is the point:
        // `applyToolCall`'s default is also 'agent', and a field that agrees
        // with a default by coincidence is not evidence of anything.
        const outcome = applyToolCall(before, { name, input: args }, { createdBy: TURN_ORIGIN })
        slot.workspace = outcome.workspace
        slot.results.push(outcome.result)

        record({
          event: 'tool_call',
          tool: name,
          outcome: classifyCall(name, outcome.result, before, outcome.workspace),
          origin: TURN_ORIGIN,
        })
        recordWorkspaceDelta(before, outcome.workspace, 'agent')

        const summary = outcome.result.ok
          ? outcome.result.summary
          : (outcome.result.message ?? outcome.result.error)

        slot.emit({ type: 'tool', name, summary, ok: outcome.result.ok })
        // Per call, not once at the end: this is what lets the desk rearrange
        // while the agent is still talking.
        slot.emit({ type: 'workspace', workspace: outcome.workspace })

        return {
          // The model reads this. A failure is returned as a RESULT, not thrown,
          // so it can correct itself rather than losing the turn.
          content: [{ type: 'text' as const, text: JSON.stringify(outcome.result) }],
          isError: !outcome.result.ok,
        }
      },
      // get_workspace_state and list_symbols are the genuinely read-only ones;
      // the rest change the desk and must not be batched as if they were free.
      { annotations: { readOnlyHint: READ_ONLY.includes(name) } },
      // The SDK types this array as SdkMcpToolDefinition<any>; matching it keeps
      // the per-tool arg types intact at each handler above.
    ),
  ) as Array<SdkMcpToolDefinition<any>>

  const server = createSdkMcpServer({ name: SERVER, version: '1.0.0', tools })
  const model = resolveModel()

  return {
    systemPrompt: buildSystemPrompt(accountConnected),
    mcpServers: { [SERVER]: server },
    // Latency, measured: see DEFAULT_EFFORT above.
    effort: resolveEffort(),
    // Not a reasoning-depth setting — a VISIBILITY one. Adaptive thinking is
    // already the default; what is not is `display`, which defaults to
    // 'omitted' and throws the summary away. On turn 2 of the end-to-end journey the
    // model spent 9-11 of its 11-14 seconds thinking before its first visible
    // token, and 'omitted' is precisely what made that a blank rail rather
    // than a legible one. Thinking happens and is billed identically
    // either way; this only decides whether we are allowed to see it.
    thinking: { type: 'adaptive', display: 'summarized' },
    ...(model !== undefined ? { model } : {}),
    // Wildcard: every FinSpace tool is pre-approved. There is no interactive
    // permission surface in this app, so an unapproved call would just hang.
    allowedTools: [`mcp__${SERVER}__*`],
    // No built-in tools. See the note at the top of this file.
    tools: [],
    maxTurns: MAX_TURNS,
    // Token-level narration, so the panel fills in as the model writes
    // instead of appearing all at once when the turn ends.
    includePartialMessages: true,
    abortController: controller,
  } as Options
}

/** A session that does not exist yet: the process is spawned when the turn
 *  starts, which is what every turn did before pre-warming. */
function coldSession(accountConnected: boolean): Session {
  const slot = idleSlot()
  const controller = new AbortController()
  return {
    slot,
    controller,
    start: (message) => query({ prompt: message, options: buildOptions(slot, accountConnected, controller) }),
  }
}

/** The ready spare, if it is the right one. A spare built under a different
 *  configuration is closed rather than used — see `fingerprintOf`. */
function takeSpare(fingerprint: string): Spare | null {
  const ready = spare
  if (ready === null) return null
  spare = null
  clearTimeout(ready.expiry)
  if (ready.fingerprint !== fingerprint) {
    logger.info('discarding a pre-warmed session: the agent configuration changed')
    ready.close()
    return null
  }
  return ready
}

function closeSpare(): void {
  const ready = spare
  spare = null
  if (ready === null) return
  clearTimeout(ready.expiry)
  ready.close()
}

/**
 * Spawn the next spare, in the background, after a turn.
 *
 * Deliberately not awaited and deliberately not on app start: a user who never
 * talks to the agent never pays for a process, and a turn never waits on a
 * warm-up. If it fails, it fails quietly and the next turn is simply cold.
 */
function warmNextSpare(fingerprint: string, accountConnected: boolean): void {
  if (!warmEnabled() || warmingSuspended || spare !== null || warming !== null) return

  const started = Date.now()
  const slot = idleSlot()
  const controller = new AbortController()

  warming = startup({ options: buildOptions(slot, accountConnected, controller) })
    .then((warm: WarmQuery) => {
      record({ event: 'session_warm', ms: Date.now() - started, ok: true })
      if (warmingSuspended) {
        warm.close()
        return
      }
      const expiry = setTimeout(closeSpare, SPARE_TTL_MS)
      // Unref'd, or an idle spare would be a reason for node to stay alive —
      // the same shape of leak as "winning a race does not cancel the loser".
      expiry.unref?.()
      spare = {
        slot,
        controller,
        fingerprint,
        start: (message) => warm.query(message),
        close: () => warm.close(),
        expiry,
      }
    })
    .catch((err: unknown) => {
      record({ event: 'session_warm', ms: Date.now() - started, ok: false })
      logger.warn(`could not pre-warm an agent session, turns will spawn on demand: ${err}`)
    })
    .finally(() => {
      warming = null
    })
}

/**
 * Close the spare and stop warming. Shutdown only.
 *
 * `ipc/agent.ts` calls this from `disposeAgent`, which is wired to
 * `will-quit`. Without it, quitting mid-session leaves a Claude Code CLI
 * running with nothing attached to it — an orphan.
 */
export function disposeAgentSessions(): void {
  warmingSuspended = true
  closeSpare()
}

/* -------------------------------------------------------------- the turn */

export async function runTurn(params: RunTurnParams): Promise<RunTurnOutcome> {
  warmingSuspended = false
  const fingerprint = fingerprintOf(params.accountConnected)
  const ready = takeSpare(fingerprint)

  try {
    if (ready !== null) {
      try {
        return await drive(params, ready, true)
      } catch (cause) {
        // A spare that failed before the user saw anything is a dead process,
        // not a failed turn. Spawning fresh costs the second we saved; not
        // spawning costs the turn. Anything that got as far as narrating or
        // moving a window is a real failure and is re-thrown — retrying it
        // would replay tool calls that already landed.
        if (ready.slot.emitted > 0 || params.signal?.aborted === true) throw cause
        logger.warn(`pre-warmed session was unusable, spawning a fresh one: ${cause}`)
      }
    }
    return await drive(params, coldSession(params.accountConnected), false)
  } finally {
    warmNextSpare(fingerprint, params.accountConnected)
  }
}

async function drive(params: RunTurnParams, session: Session, warm: boolean): Promise<RunTurnOutcome> {
  const { slot, controller } = session

  slot.open = true
  slot.workspace = params.workspace
  slot.results = []
  slot.emitted = 0
  slot.emit = (event) => {
    slot.emitted += 1
    params.emit(event)
  }

  const unlink = linkAbort(controller, params.signal)
  let sdkMs: number | null = null

  try {
    const response = session.start(params.message)

    for await (const event of response) {
      if (event.type === 'stream_event') {
        const raw = event.event
        if (raw.type === 'content_block_delta') {
          // Two delta types on one stream, kept apart all the way to the panel.
          // Concatenating a reasoning summary into the narration would put "the
          // user wants ETH beside BTC, so I should pin the incumbents" on screen
          // in the voice the agent uses for what it DID — which is worse than
          // silence, because the user cannot tell a plan from an outcome.
          if (raw.delta.type === 'text_delta') slot.emit({ type: 'text', delta: raw.delta.text })
          else if (raw.delta.type === 'thinking_delta') {
            slot.emit({ type: 'thinking', delta: raw.delta.thinking })
          }
        }
        continue
      }

      if (event.type === 'result') {
        // Exactly one result per turn — the turn-complete signal.
        sdkMs = typeof event.duration_ms === 'number' ? event.duration_ms : null
        if (event.subtype !== 'success') {
          throw new Error(`agent turn ended: ${event.subtype}`)
        }
        break
      }
    }

    return { workspace: slot.workspace, results: slot.results, sdkMs, warm }
  } finally {
    // Before anything else: a late tool call from a process that has not
    // noticed the turn is over must not reach the next turn's desk.
    slot.open = false
    unlink()
  }
}

/** The SDK takes an AbortController, and a pre-warmed session was handed one
 *  before the turn's signal existed. Returns the undo, so a finished turn does
 *  not leave a listener on a signal it no longer cares about. */
function linkAbort(controller: AbortController, signal?: AbortSignal): () => void {
  if (!signal) return () => {}
  if (signal.aborted) {
    controller.abort()
    return () => {}
  }
  const onAbort = (): void => controller.abort()
  signal.addEventListener('abort', onAbort, { once: true })
  return () => signal.removeEventListener('abort', onAbort)
}
