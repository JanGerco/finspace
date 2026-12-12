// The loop, with the Agent SDK mocked.
//
// What matters here is not that the SDK works. It is that the tools we hand it
// drive the REAL reducer, that a rejected call comes back as a correctable
// result rather than an exception, that the desk is emitted per call so the UI
// can animate mid-turn, and — the security-relevant one — that every built-in
// Claude Code tool is removed. No subprocess, no network, no login.
//
// Since pre-warming arrived it also has to prove that pre-warming a CLI process cannot
// cost a turn: the second half of this file is entirely about what happens when
// the spare is wrong, dead, cancelled, or disabled.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultWorkspace, createWorkspace } from '@shared/workspace'
import type { AgentEventBody } from '@shared/agent-events'

/** Handlers registered by the code under test, keyed by bare tool name. */
type Handler = (args: unknown) => Promise<{ isError?: boolean }>
const handlers = new Map<string, Handler>()
let capturedOptions: Record<string, unknown> = {}

/** What the fake model "does" this turn: tool calls, then text. */
let plan: Array<{ tool: string; input: unknown } | { text: string }> = []

/** What the SDK was asked to spawn, and what became of it. `cold` is a process
 *  spawned while the user waits; `warm` is one spawned ahead of time. */
const processes = { cold: 0, warm: 0, claimed: 0, closed: 0 }

/** How the next pre-warm behaves. The two failures are the ones that matter:
 *  a spare that never starts, and one that died while it waited. */
let warmBehaviour: 'ok' | 'refuses-to-start' | 'dies-before-the-turn' = 'ok'

/** Telemetry the loop wrote, without touching a disk or an Electron app. */
let recorded: Array<Record<string, unknown>> = []

vi.mock('../services/logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))

vi.mock('../services/telemetry', () => ({
  record: (event: Record<string, unknown>) => {
    recorded.push(event)
  },
  recordWorkspaceDelta: () => {},
}))

vi.mock('@anthropic-ai/claude-agent-sdk', () => {
  /**
   * One turn's worth of messages.
   *
   * The tools are read out of the OPTIONS this session was built with, not out
   * of the module-level registry — with a spare in play there are two live sets
   * of handlers at once, each closed over its own turn state, and a fake model
   * that always called the most recently registered one would prove nothing
   * about which session actually served the turn.
   */
  const stream = (options: Record<string, unknown>) => {
    capturedOptions = options
    const servers = options.mcpServers as Record<string, { tools: { name: string; handler: Handler }[] }>
    const own = new Map(servers.finspace.tools.map((t) => [t.name, t.handler]))
    const controller = options.abortController as AbortController | undefined

    return (async function* () {
      for (const step of plan) {
        if (controller?.signal.aborted === true) {
          const aborted = new Error('Aborted')
          aborted.name = 'AbortError'
          throw aborted
        }
        if ('tool' in step) {
          const handler = own.get(step.tool)
          if (!handler) throw new Error(`fake model called unknown tool ${step.tool}`)
          await handler(step.input)
        } else {
          yield {
            type: 'stream_event',
            event: { type: 'content_block_delta', delta: { type: 'text_delta', text: step.text } },
          }
        }
      }
      yield { type: 'result', subtype: 'success', duration_ms: 11_000 }
    })()
  }

  return {
    tool: (name: string, _d: string, _schema: unknown, handler: Handler, extras: unknown) => {
      handlers.set(name, handler)
      return { name, handler, extras }
    },
    createSdkMcpServer: (opts: unknown) => opts,
    query: ({ options }: { prompt: string; options: Record<string, unknown> }) => {
      processes.cold += 1
      return stream(options)
    },
    startup: async ({ options }: { options: Record<string, unknown> }) => {
      if (warmBehaviour === 'refuses-to-start') throw new Error('claude: command not found')
      processes.warm += 1
      return {
        query: (_prompt: string) => {
          processes.claimed += 1
          if (warmBehaviour === 'dies-before-the-turn') throw new Error('write EPIPE')
          return stream(options)
        },
        close: () => {
          processes.closed += 1
        },
      }
    },
  }
})

const { disposeAgentSessions, runTurn } = await import('./loop')

/** Let the background warm-up settle. It is deliberately not awaited by the
 *  turn that triggers it, so a test that wants to see it has to wait. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function collect(): { events: AgentEventBody[]; emit: (e: AgentEventBody) => void } {
  const events: AgentEventBody[] = []
  return { events, emit: (e) => events.push(e) }
}

beforeEach(() => {
  handlers.clear()
  capturedOptions = {}
  plan = []
  recorded = []
  warmBehaviour = 'ok'
  processes.cold = 0
  processes.warm = 0
  processes.claimed = 0
  processes.closed = 0
})

afterEach(async () => {
  // A spare left over from one test would silently serve the next one's first
  // turn, which is exactly the confusion this module exists to avoid.
  delete process.env.FINSPACE_AGENT_WARM
  disposeAgentSessions()
  await settle()
})

describe('tools drive the real reducer', () => {
  it('applies a call and returns the changed desk', async () => {
    plan = [{ tool: 'create_window', input: { type: 'orderbook' } }, { text: 'Added the book.' }]
    const { events, emit } = collect()

    const out = await runTurn({
      message: 'add an order book',
      workspace: createWorkspace({ name: 'w' }),
      accountConnected: false,
      emit,
    })

    expect(out.workspace.windows.map((w) => w.type)).toEqual(['orderbook'])
    expect(out.workspace.windows[0].createdBy).toBe('agent')
    expect(events.filter((e) => e.type === 'text')).toHaveLength(1)
  })

  it('emits the desk after EACH call, so the UI can animate mid-turn', async () => {
    plan = [
      { tool: 'create_window', input: { type: 'orderbook' } },
      { tool: 'create_window', input: { type: 'derivatives' } },
    ]
    const { events, emit } = collect()

    await runTurn({
      message: 'build it',
      workspace: createWorkspace({ name: 'w' }),
      accountConnected: false,
      emit,
    })

    const snapshots = events.filter((e) => e.type === 'workspace')
    expect(snapshots).toHaveLength(2)
    // Growing, not two copies of the final state.
    expect((snapshots[0] as { workspace: { windows: unknown[] } }).workspace.windows).toHaveLength(1)
    expect((snapshots[1] as { workspace: { windows: unknown[] } }).workspace.windows).toHaveLength(2)
  })

  it('keeps context binding working end to end (Scenario D)', async () => {
    const base = createDefaultWorkspace()
    const chart = base.windows.find((w) => w.type === 'chart')!
    plan = [
      { tool: 'set_window_context_binding', input: { windowId: chart.id, symbol: 'BTC' } },
      { tool: 'set_workspace_context', input: { symbol: 'SOL' } },
    ]
    const { emit } = collect()

    const out = await runTurn({
      message: 'switch everything to SOL but keep the BTC chart',
      workspace: base,
      accountConnected: false,
      emit,
    })

    expect(out.workspace.context.symbol).toBe('SOL')
    const pinned = out.workspace.windows.find((w) => w.id === chart.id)
    expect(pinned?.contextBinding.symbol).toBe('BTC')
  })
})

describe('failures are correctable, not fatal', () => {
  it('returns an error result and leaves the desk intact', async () => {
    plan = [{ tool: 'move_window', input: { windowId: 'nope', x: 0, y: 0 } }]
    const { events, emit } = collect()
    const before = createDefaultWorkspace()

    const out = await runTurn({
      message: 'move it',
      workspace: before,
      accountConnected: false,
      emit,
    })

    expect(out.results[0].ok).toBe(false)
    expect(out.workspace.windows).toHaveLength(before.windows.length)
    expect(events.find((e) => e.type === 'tool')).toMatchObject({ ok: false })
  })
})

describe('the model gets no built-in tools', () => {
  it('removes every Claude Code built-in — no Bash, Read, Write in a trading app', async () => {
    plan = [{ text: 'hi' }]
    const { emit } = collect()

    await runTurn({
      message: 'hello',
      workspace: createWorkspace({ name: 'w' }),
      accountConnected: true,
      emit,
    })

    // An empty array is the SDK's "disable all built-ins" signal. A preset or a
    // populated list here would put filesystem and shell access in reach.
    expect(capturedOptions.tools).toEqual([])
    expect(capturedOptions.allowedTools).toEqual(['mcp__finspace__*'])
    expect(capturedOptions.includePartialMessages).toBe(true)
    expect(String(capturedOptions.systemPrompt)).toContain('account is connected')
  })

  it('registers the whole workspace tool surface and nothing else', async () => {
    plan = [{ text: 'hi' }]
    const { emit } = collect()
    await runTurn({
      message: 'hello',
      workspace: createWorkspace({ name: 'w' }),
      accountConnected: false,
      emit,
    })

    expect(handlers.size).toBeGreaterThanOrEqual(9)
    expect([...handlers.keys()]).toContain('set_window_context_binding')
    expect([...handlers.keys()].some((n) => /read|write|bash|edit/i.test(n))).toBe(false)
  })
})

describe('reasoning effort is chosen, not defaulted', () => {
  // The SDK's own default is 'high'. Shipping that unexamined cost the
  // end-to-end journey ~8s a walk; see DEFAULT_EFFORT in loop.ts for the measurement.
  const run = async (): Promise<void> => {
    plan = [{ text: 'hi' }]
    const { emit } = collect()
    await runTurn({
      message: 'hello',
      workspace: createWorkspace({ name: 'w' }),
      accountConnected: false,
      emit,
    })
  }

  afterEach(() => {
    delete process.env.FINSPACE_AGENT_EFFORT
    delete process.env.FINSPACE_AGENT_MODEL
  })

  it('sends the measured default rather than letting the SDK pick', async () => {
    await run()
    expect(capturedOptions.effort).toBe('low')
  })

  it('lets the harness override it, which is how the levels were compared', async () => {
    process.env.FINSPACE_AGENT_EFFORT = 'high'
    await run()
    expect(capturedOptions.effort).toBe('high')
  })

  it('falls back rather than forwarding a value the SDK would reject', async () => {
    // A typo in an env var must not take a trading desk's agent down mid-turn.
    process.env.FINSPACE_AGENT_EFFORT = 'ludicrous'
    await run()
    expect(capturedOptions.effort).toBe('low')
  })

  it('names no model by default, so the app rides the user Claude Code setup', async () => {
    await run()
    expect(capturedOptions).not.toHaveProperty('model')
  })

  it('forwards an explicitly measured model when one is named', async () => {
    process.env.FINSPACE_AGENT_MODEL = 'claude-sonnet-5'
    await run()
    expect(capturedOptions.model).toBe('claude-sonnet-5')
  })
})

describe('a turn runs on a process that already existed', () => {
  const run = async (accountConnected = false): Promise<{ warm: boolean; sdkMs: number | null }> => {
    plan = [{ tool: 'create_window', input: { type: 'orderbook' } }, { text: 'done' }]
    const { emit } = collect()
    const out = await runTurn({
      message: 'add an order book',
      workspace: createWorkspace({ name: 'w' }),
      accountConnected,
      emit,
    })
    return { warm: out.warm, sdkMs: out.sdkMs }
  }

  it('spawns for the first turn, then serves the second from the spare', async () => {
    // Nothing is pre-warmed on app start: a user who never talks to the agent
    // never pays for a process.
    expect(await run()).toMatchObject({ warm: false })
    expect(processes.cold).toBe(1)

    await settle()
    expect(processes.warm).toBe(1)

    expect(await run()).toMatchObject({ warm: true })
    // The second turn spawned nothing while the user waited.
    expect(processes.cold).toBe(1)
    expect(processes.claimed).toBe(1)
  })

  it('reports the SDK duration, which is what makes the gap measurable', async () => {
    expect((await run()).sdkMs).toBe(11_000)
  })

  it('warms the next one as soon as a turn is over', async () => {
    await run()
    await settle()
    await run()
    await settle()
    // One in hand at all times, never two.
    expect(processes.warm).toBe(2)
    expect(processes.closed).toBe(0)
  })

  it('does not pre-warm at all when the escape hatch is set', async () => {
    process.env.FINSPACE_AGENT_WARM = '0'
    await run()
    await settle()
    await run()
    expect(processes.warm).toBe(0)
    expect(processes.cold).toBe(2)
  })
})

describe('a spare must never cost a turn', () => {
  const run = async (accountConnected = false, signal?: AbortSignal): Promise<unknown> => {
    plan = [{ tool: 'create_window', input: { type: 'orderbook' } }, { text: 'done' }]
    const { emit } = collect()
    return runTurn({
      message: 'add an order book',
      workspace: createWorkspace({ name: 'w' }),
      accountConnected,
      emit,
      signal,
    })
  }

  it('degrades to spawning on demand when nothing will pre-warm', async () => {
    warmBehaviour = 'refuses-to-start'
    await run()
    await settle()
    const out = (await run()) as { warm: boolean; workspace: { windows: unknown[] } }
    // Exactly the behaviour this file had before pre-warming existed.
    expect(out.warm).toBe(false)
    expect(out.workspace.windows).toHaveLength(1)
    expect(processes.cold).toBe(2)
  })

  it('replaces a spare that died while it waited, rather than losing the turn', async () => {
    await run()
    await settle()
    expect(processes.warm).toBe(1)

    warmBehaviour = 'dies-before-the-turn'
    const out = (await run()) as { warm: boolean; workspace: { windows: unknown[] } }

    expect(out.warm).toBe(false)
    expect(processes.claimed).toBe(1)
    // Spawned fresh, and the turn's one tool call landed exactly once — a
    // retry that replayed the call would leave two windows here.
    expect(processes.cold).toBe(2)
    expect(out.workspace.windows).toHaveLength(1)
  })

  it('discards a spare built under a different configuration', async () => {
    await run(false)
    await settle()
    expect(processes.warm).toBe(1)

    // The account was connected between turns, so the spare's system prompt is
    // now the wrong one.
    const out = (await run(true)) as { warm: boolean }
    expect(out.warm).toBe(false)
    expect(processes.closed).toBe(1)
    expect(processes.claimed).toBe(0)
    expect(String(capturedOptions.systemPrompt)).toContain('account is connected')
  })

  it('does not wedge the next turn when one is cancelled', async () => {
    await run()
    await settle()

    const aborted = AbortSignal.abort()
    await expect(run(false, aborted)).rejects.toMatchObject({ name: 'AbortError' })

    // A cancelled turn takes its whole process with it; the next one is served
    // by a spare warmed after the cancellation, not by the wreckage.
    await settle()
    const out = (await run()) as { warm: boolean; workspace: { windows: unknown[] } }
    expect(out.warm).toBe(true)
    expect(out.workspace.windows).toHaveLength(1)
  })

  it('closes the spare on disposal, so quitting leaves nothing running', async () => {
    await run()
    await settle()
    expect(processes.warm).toBe(1)

    disposeAgentSessions()
    expect(processes.closed).toBe(1)

    // And it stays closed: disposal also stops the warming that a turn would
    // otherwise start on its way out.
    await settle()
    expect(processes.warm).toBe(1)
  })
})

describe('what the turn writes down', () => {
  it('records each call, and separates an accepted no-op from a real change', async () => {
    const base = createDefaultWorkspace()
    plan = [
      { tool: 'create_window', input: { type: 'orderbook' } },
      // Already the desk's symbol: accepted, and changes nothing.
      { tool: 'set_workspace_context', input: { symbol: base.context.symbol } },
      { tool: 'move_window', input: { windowId: 'nope', x: 0, y: 0 } },
      { tool: 'get_workspace_state', input: {} },
    ]
    const { emit } = collect()
    await runTurn({ message: 'go', workspace: base, accountConnected: false, emit })

    expect(recorded.filter((e) => e.event === 'tool_call')).toEqual([
      { event: 'tool_call', tool: 'create_window', outcome: 'ok', origin: 'agent' },
      { event: 'tool_call', tool: 'set_workspace_context', outcome: 'noop', origin: 'agent' },
      { event: 'tool_call', tool: 'move_window', outcome: 'rejected', origin: 'agent' },
      // Reading the desk changes nothing BY DESIGN, and must not be counted as
      // a miss — the no-op rate is a defect measure, not a traffic measure.
      { event: 'tool_call', tool: 'get_workspace_state', outcome: 'ok', origin: 'agent' },
    ])
  })

  it('records how long pre-warming took, so a spare that stopped working shows', async () => {
    plan = [{ text: 'hi' }]
    const { emit } = collect()
    await runTurn({ message: 'hello', workspace: createWorkspace({ name: 'w' }), accountConnected: false, emit })
    await settle()

    expect(recorded.filter((e) => e.event === 'session_warm')).toEqual([
      { event: 'session_warm', ms: expect.any(Number), ok: true },
    ])
  })
})
