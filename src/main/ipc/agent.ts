// Agent-turn IPC.
//
// The renderer sends an instruction plus the desk it currently holds; this
// module runs the model loop and streams the consequences back on
// IPC.AGENT_EVENT.
//
// There is no API key: the loop runs on the user's Claude Code subscription
// via the Agent SDK, so this app stores no credential at all.
//
// One turn at a time per window. A second send while one is in flight cancels
// the first rather than interleaving two streams of narration into the same
// conversation, which would be unreadable and would race on workspace state.

import { app, ipcMain } from 'electron'
import type { WebContents } from 'electron'
import { IPC } from '../../shared/ipc-channels'
import { workspaceSchema } from '@shared/workspace'
import type {
  AgentEventBody,
  AgentSendRequest,
  AgentSendResult,
  AgentTitleRequest,
} from '@shared/agent-events'
import type { Workspace } from '@shared/workspace'
import { getLogger } from '../services/logger'
import { getAccountAddress } from '../services/settings'
import { initTelemetry, record, recordWorkspaceDelta } from '../services/telemetry'
import { resolveDataSource } from '../providers/source'
import { disposeAgentSessions, runTurn } from '../agent/loop'
import { generateDeskTitle } from '../agent/title'

const logger = getLogger('agent')

/** In-flight turn per renderer, so a cancel hits the right one. */
const inFlight = new Map<number, AbortController>()

/**
 * The desk as main last knew it, per renderer.
 *
 * Main sees a desk at exactly two moments: when a turn ends holding the one it
 * just changed, and when the next instruction arrives carrying the one the
 * renderer holds now. The difference between those two is everything the HUMAN
 * did in between, which is the only way this process learns that a window was
 * dragged into existence at all — telemetry adds no IPC channel, and the
 * renderer is not instrumented.
 *
 * What that misses is stated plainly in `services/telemetry.ts`: a user who
 * never sends an instruction is invisible, and so is a window created and
 * removed between two turns.
 */
const lastSeen = new Map<number, Workspace>()

/** Turns since the process started. Not a session id — telemetry has none, on
 *  purpose — just something to correlate a start with its end. */
let turnCount = 0

export function registerAgentHandlers(): void {
  // Registering the agent is the last thing that happens at boot, which makes
  // it the honest place to say the app started. Telemetry has no init of its
  // own in `index.ts` — and doing it here has the side benefit that a run which never gets this far writes nothing,
  // which is the correct record of a boot that failed.
  initTelemetry({ source: resolveDataSource() })

  // Quitting must not leave a pre-warmed CLI process behind. `index.ts` wires
  // `will-quit` to `disposeMarket` and nothing else, so the agent registers
  // its own — guarded, because the
  // headless harness's Electron stub is `app.getPath` and nothing more.
  if (typeof app.on === 'function') app.on('will-quit', disposeAgent)

  ipcMain.handle(IPC.AGENT_SEND, async (event, raw: unknown): Promise<AgentSendResult> => {
    const sender = event.sender
    const request = parseRequest(raw)
    if (!request) {
      return { ok: false, error: 'Malformed agent request.', results: [] }
    }

    const { turnId } = request

    // Every tool call is logged as it happens. Without this a finished turn
    // leaves no trace but the saved workspace, and reconstructing what the
    // agent did from the desk it left behind loses the order, the failures and
    // the timing — which is most of what tuning the system prompt needs to see. Narration
    // deltas are deliberately not logged; they arrive token by token.
    const started = Date.now()
    const turn = (turnCount += 1)
    let toolCalls = 0
    const emit = (body: AgentEventBody): void => {
      if (body.type === 'tool') {
        toolCalls += 1
        const outcome = body.ok ? 'ok' : 'REJECTED'
        logger.info(`  ${body.name} — ${outcome}: ${body.summary}`)
      }
      send(sender, { ...body, turnId } as never)
    }

    logger.info(`turn ${turnId}: ${truncate(request.message, 200)}`)

    // What the human did to the desk since main last looked at it. Recorded
    // before the turn runs, so the human's window and the agent's window are
    // never attributed to each other.
    const previous = lastSeen.get(sender.id)
    if (previous !== undefined) recordWorkspaceDelta(previous, request.workspace, 'user')
    record({ event: 'turn_started', turn })

    // Supersede rather than queue — see the note at the top of the file.
    inFlight.get(sender.id)?.abort()
    const controller = new AbortController()
    inFlight.set(sender.id, controller)

    emit({ type: 'started' })

    try {
      const outcome = await runTurn({
        message: request.message,
        workspace: request.workspace,
        accountConnected: (await getAccountAddress()) !== null,
        emit,
        signal: controller.signal,
      })
      emit({ type: 'done' })
      lastSeen.set(sender.id, outcome.workspace)
      const ms = Date.now() - started
      record({
        event: 'turn_ended',
        turn,
        outcome: 'ok',
        ms,
        sdkMs: outcome.sdkMs,
        // The gap between the two is the part of a turn that is not the model.
        // Pre-warming is entirely about this number; without both halves,
        // "the agent got faster" is indistinguishable from "the model did".
        overheadMs: outcome.sdkMs === null ? null : ms - outcome.sdkMs,
        toolCalls,
        warm: outcome.warm,
      })
      logger.info(`turn ${turnId} done — ${toolCalls} tool calls in ${ms}ms`)
      return { ok: true, results: outcome.results }
    } catch (cause) {
      const message = describe(cause)
      record({
        event: 'turn_ended',
        turn,
        outcome: controller.signal.aborted ? 'cancelled' : 'error',
        ms: Date.now() - started,
        sdkMs: null,
        overheadMs: null,
        toolCalls,
        // A failed turn does not come back with its provenance. `warm` is
        // therefore only meaningful on `outcome: 'ok'`, and the reader treats
        // it that way.
        warm: false,
      })
      // Logged with the cause, surfaced without it: an SDK error can carry
      // request details, and nothing from this path should reach the renderer
      // unfiltered.
      logger.error('agent turn failed', cause)
      emit({ type: 'error', message })
      return { ok: false, error: message, results: [] }
    } finally {
      if (inFlight.get(sender.id) === controller) inFlight.delete(sender.id)
    }
  })

  // Deliberately NOT part of the one-turn-at-a-time rule above: naming a desk
  // is a separate, toolless turn that touches no workspace, so cancelling the
  // user's conversation to write a title would be absurd. It carries its own
  // timeout instead (see agent/title.ts).
  ipcMain.handle(IPC.AGENT_TITLE, async (_event, raw: unknown): Promise<string | null> => {
    const request = parseTitleRequest(raw)
    if (!request) return null
    const title = await generateDeskTitle(request)
    if (title) logger.info(`titled a saved desk: ${title}`)
    return title
  })

  ipcMain.handle(IPC.AGENT_CANCEL, (event) => {
    inFlight.get(event.sender.id)?.abort()
    inFlight.delete(event.sender.id)
  })
}

export function disposeAgent(): void {
  for (const controller of inFlight.values()) controller.abort()
  inFlight.clear()
  lastSeen.clear()
  // The half that matters at quit: an in-flight turn dies with its controller,
  // but a session warmed for the turn that never came has nothing pointing at
  // it and would outlive the app.
  disposeAgentSessions()
}

/** Validate at the boundary — the workspace crossed a process gap to get here. */
function parseRequest(raw: unknown): AgentSendRequest | null {
  if (typeof raw !== 'object' || raw === null) return null
  const candidate = raw as Partial<AgentSendRequest>
  if (typeof candidate.turnId !== 'string' || candidate.turnId.length === 0) return null
  if (typeof candidate.message !== 'string' || candidate.message.trim().length === 0) return null

  const workspace = workspaceSchema.safeParse(candidate.workspace)
  if (!workspace.success) return null

  return { turnId: candidate.turnId, message: candidate.message, workspace: workspace.data }
}

/** Same boundary discipline as a turn: the workspace crossed a process gap. */
function parseTitleRequest(raw: unknown): AgentTitleRequest | null {
  if (typeof raw !== 'object' || raw === null) return null
  const candidate = raw as Partial<AgentTitleRequest>
  if (typeof candidate.instruction !== 'string' || candidate.instruction.trim().length === 0) {
    return null
  }
  const workspace = workspaceSchema.safeParse(candidate.workspace)
  if (!workspace.success) return null
  return { instruction: candidate.instruction, workspace: workspace.data }
}

/** Instructions are free text; the log is a log, not a transcript. */
function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length <= max ? flat : `${flat.slice(0, max)}…`
}

function send(sender: WebContents, event: unknown): void {
  // A window closed mid-turn is normal, not an error worth failing the turn for.
  if (sender.isDestroyed()) return
  sender.send(IPC.AGENT_EVENT, event)
}

/** User-facing, and deliberately free of anything the SDK might have attached. */
function describe(cause: unknown): string {
  if (cause instanceof Error) {
    if (cause.name === 'AbortError') return 'Cancelled.'
    // There is no API key to be wrong — a 401 here means the Claude Code
    // login the SDK runs on has expired, which the user fixes outside FinSpace.
    if (cause.message.includes('401') || cause.message.toLowerCase().includes('authentication')) {
      return 'Claude Code is not signed in. Run `claude` in a terminal to sign in, then try again.'
    }
    if (cause.message.includes('429')) return 'Rate limited — try again in a moment.'
    return 'The agent could not complete that turn.'
  }
  return 'The agent could not complete that turn.'
}
