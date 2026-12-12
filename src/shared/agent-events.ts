// The agent turn protocol — main <-> renderer.
//
// The agent loop runs in MAIN, because that is where the Agent SDK — and every
// network call it makes — belongs; the renderer never talks to a model, and
// there is no credential anywhere for it to see. It sends an instruction plus
// the workspace it currently holds; main drives the model, applies each tool
// call through the SAME reducer the UI uses, and streams the consequences back.
//
// Why the workspace travels with the request instead of living in main: the
// renderer's store is the authority while a human is dragging. Sending a
// snapshot per turn keeps one owner and avoids a second copy drifting in main
// between turns.

import type { ToolResult, Workspace } from './workspace'

/** One instruction from the user. `turnId` correlates every event below. */
export interface AgentSendRequest {
  turnId: string
  message: string
  /** The desk as the renderer currently holds it. */
  workspace: Workspace
}

/**
 * Streamed back on `IPC.AGENT_EVENT`, in order, all tagged with `turnId`.
 *
 * `workspace` events are emitted after EACH tool call rather than once at the
 * end. That is what makes the live desk work: the desk rearranges while the agent is
 * still talking, instead of snapping into place after it finishes.
 */
export type AgentEvent =
  | { type: 'started'; turnId: string }
  /** A chunk of the agent's narration. Concatenate in arrival order. */
  | { type: 'text'; turnId: string; delta: string }
  /**
   * A chunk of the model's SUMMARIZED reasoning, streamed while it works.
   *
   * A separate variant rather than more `text`, and the separation is the whole
   * point: this is what the agent is considering, not what it did. It exists so
   * the panel can fill the gap before the first narration token with
   * something true, and it is provisional by contract — a consumer must render
   * it as replaceable and must not fold it into the transcript's record of the
   * turn. Absent entirely when the model answers without thinking.
   */
  | { type: 'thinking'; turnId: string; delta: string }
  /** A tool call the model made, after it was applied (or rejected). */
  | {
      type: 'tool'
      turnId: string
      /** Tool name as the model called it. */
      name: string
      /** The reducer's own account of what happened — including the case where
       *  what happened is not what was asked (a clamped resize, say). */
      summary: string
      ok: boolean
    }
  /** The desk after the most recent tool call. Replace wholesale. */
  | { type: 'workspace'; turnId: string; workspace: Workspace }
  | { type: 'done'; turnId: string }
  /** The turn failed. `message` is safe to show to the user as-is. */
  | { type: 'error'; turnId: string; message: string }

/** Resolved value of `IPC.AGENT_SEND` — the turn's terminal state only. The
 *  interesting output arrived as events. */
export interface AgentSendResult {
  ok: boolean
  /** Present when ok is false: the same text as the final `error` event. */
  error?: string
  /** Every tool result of the turn, for tests and for the action log. */
  results: ToolResult[]
}

/** What `IPC.AGENT_TITLE` takes: the request that shaped the desk, and the
 *  desk itself. Main validates the workspace at the boundary, as it does for a
 *  turn. */
export interface AgentTitleRequest {
  instruction: string
  workspace: Workspace
}

/**
 * A union-safe Omit. Plain `Omit<AgentEvent, 'turnId'>` collapses the union to
 * the keys every member shares (just `type`), which silently makes every
 * payload field an error. This distributes over the union instead.
 */
export type Distribute<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** What the loop emits before the turn id is stamped on. */
export type AgentEventBody = Distribute<AgentEvent, 'turnId'>
