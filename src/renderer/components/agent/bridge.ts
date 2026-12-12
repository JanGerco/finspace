// The agent half of `window.api`, resolved by asking rather than asserting.
//
// and `onEvent` are not: their channels exist in `ipc-channels.ts`
// (AGENT_SEND / AGENT_CANCEL / AGENT_EVENT) and main's loop is landing in
// parallel, but `src/preload` belongs to another track and attaches them on its
// own schedule. So the rail probes the object it was handed instead of trusting
// a declaration, for two reasons that outlive the current sprint: under the
// test renderer there is no preload at all, and in production a bridge that
// failed to attach must produce a rail that SAYS so rather than one that throws
// on mount and leaves the desk with no way to talk to the agent.
//
// Everything below is a type predicate over `unknown`. There is no cast that
// tells the compiler something the runtime has not just checked.

import type { AgentEvent, AgentSendRequest, AgentSendResult } from '@shared/agent-events'

/** The turn-driving half. Landing in the preload alongside main's loop. */
export interface AgentLoopBridge {
  send(request: AgentSendRequest): Promise<AgentSendResult>
  /** Best-effort — main may already be past the point of stopping. */
  cancel(turnId: string): Promise<void>
  /** Returns its own unsubscribe, the shape `market.onUpdate` already uses. */
  onEvent(listener: (event: AgentEvent) => void): () => void
}

function member(target: unknown, key: string): unknown {
  if (typeof target !== 'object' || target === null) return undefined
  return Reflect.get(target, key)
}

function callable(target: unknown, key: string): boolean {
  return typeof member(target, key) === 'function'
}

function isLoopBridge(value: unknown): value is AgentLoopBridge {
  return callable(value, 'send') && callable(value, 'cancel') && callable(value, 'onEvent')
}

/** `window.api.agent`, as an unknown — the declared type says it is always
 *  there, and at runtime that is exactly the assumption worth not making. */
function agentSurface(): unknown {
  return member(member(globalThis, 'api'), 'agent')
}

export function resolveAgentLoopBridge(): AgentLoopBridge | null {
  const agent = agentSurface()
  return isLoopBridge(agent) ? agent : null
}
