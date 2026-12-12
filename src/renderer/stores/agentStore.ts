// The transcript — the renderer's half of the turn protocol.
//
// Main runs the Anthropic loop, so nothing here decides anything. This store is
// a projection of an ordered `AgentEvent` stream onto something a human can
// read, and `ingest` is its only writer. That is deliberate: the arrival order
// of the stream IS the meaning of a turn — the agent talks, acts, talks again —
// and a store that recomputed state from a bag of fields would lose it.
//
// The workspace is NOT in here. A `workspace` event is forwarded straight into
// the workspace store, the one action layer, and this store keeps no copy:
// a second copy would drift the instant the user drags a window mid-turn.

import { create } from 'zustand'
import type { AgentEvent } from '@shared/agent-events'
import { useWorkspaceStore } from './workspaceStore'

/**
 * One rendered element of a turn.
 *
 * Text and actions INTERLEAVE, because the desk should be visibly rearranging
 * while the agent is still talking. Keeping an ordered block list rather than
 * one narration string plus a chip list is what preserves which sentence a tool
 * call happened under — "I've pinned your BTC chart" reads as a caption for the
 * chip beneath it, and reads as nothing at all once the two are separated.
 */
export type TurnBlock =
  | { kind: 'text'; id: string; text: string }
  | { kind: 'action'; id: string; name: string; summary: string; ok: boolean }

/**
 * `sending` is before main has acknowledged; `streaming` from `started` on.
 * The three terminal states are distinguished because they read differently to
 * a user: a turn that finished, one that broke, and one they stopped.
 */
export type TurnStatus = 'sending' | 'streaming' | 'done' | 'error' | 'cancelled'

export interface AgentTurn {
  /** The `turnId` every event of this turn is tagged with. */
  id: string
  /** What the user typed, verbatim. The transcript is a record, not a paraphrase. */
  instruction: string
  blocks: TurnBlock[]
  status: TurnStatus
  /**
   * The model's most recent summarized reasoning — deliberately NOT a block.
   *
   * Blocks are the turn's record; this is a live slot holding exactly one
   * provisional thought. Narration replaces it and the turn settling drops it,
   * so reasoning never accumulates behind the answer and a turn scrolled back
   * to later shows what the agent said and did, not what it considered on the
   * way.
   *
   * A tool call does NOT drop it, and that is measured rather than chosen: the
   * summary lands in the same tick as the call it explains (6.1s and 6.1s on a
   * live first turn), so clearing on `tool` would show the thought for a frame and
   * then take it away. It closes it instead — `streaming: false` means the next
   * thinking delta starts a NEW thought rather than gluing itself onto the
   * finished one, which is the difference between two thoughts and one run-on
   * sentence the model never wrote.
   */
  reasoning: { text: string; streaming: boolean } | null
  /** Set with status 'error'. Safe to render — the protocol guarantees it never
   *  carries the key. */
  error: string | null
}

export function isTerminal(status: TurnStatus): boolean {
  return status === 'done' || status === 'error' || status === 'cancelled'
}

/** Every event except `workspace`, which never reaches a turn. */
type TurnEvent = Exclude<AgentEvent, { type: 'workspace' }>

interface AgentStore {
  /** Oldest first, the order they are read in. */
  turns: AgentTurn[]
  /** The turn main is still working on. The composer locks on this being set,
   *  so it is derived state kept explicitly rather than scanned for: a scan
   *  would unlock the composer one render late. */
  activeTurnId: string | null
  /** null until the bridge has been asked. A rail that offers a key form before
   *  it has looked flashes one at every user who already has a key. */
  /** Turn ids are `turn_1`, `turn_2` … — the reducer's own `win_N` convention,
   *  and a counter rather than a uuid so tests read as prose. */
  turnSeq: number

  /** Opens a turn and returns its id, which the caller sends to main. */
  beginTurn: (instruction: string) => string
  ingest: (event: AgentEvent) => void
  cancelTurn: (turnId: string) => void
  reset: () => void
}

/** Deltas land on the trailing text block, or open one. Block ids come from the
 *  length at push time; blocks only ever grow, so they stay unique and stable —
 *  which is what keeps React from remounting a paragraph on every token. */
function appendText(blocks: TurnBlock[], delta: string): TurnBlock[] {
  const last = blocks[blocks.length - 1]
  if (last && last.kind === 'text') {
    return [...blocks.slice(0, -1), { ...last, text: last.text + delta }]
  }
  return [...blocks, { kind: 'text', id: `b${blocks.length}`, text: delta }]
}

/**
 * Returns the turn unchanged when the event says nothing new — including every
 * event that arrives after the turn has settled. Both the event stream and the
 * `send` promise can report a terminal state, so "settling a settled turn is a
 * no-op" is the rule that lets the caller use the promise as a safety net
 * without double-reporting when both arrive.
 */
function applyEvent(turn: AgentTurn, event: TurnEvent): AgentTurn {
  if (isTerminal(turn.status)) return turn

  switch (event.type) {
    case 'started':
      // Identity-preserving so a duplicate `started` does not re-render the
      // whole transcript for nothing.
      return turn.status === 'streaming' ? turn : { ...turn, status: 'streaming' }
    case 'text':
      return {
        ...turn,
        status: 'streaming',
        reasoning: null,
        blocks: appendText(turn.blocks, event.delta),
      }
    case 'thinking': {
      const open = turn.reasoning?.streaming === true ? turn.reasoning.text : ''
      return { ...turn, status: 'streaming', reasoning: { text: open + event.delta, streaming: true } }
    }
    case 'tool':
      return {
        ...turn,
        status: 'streaming',
        // Kept on screen, closed for appending. See `reasoning` above.
        reasoning: turn.reasoning === null ? null : { ...turn.reasoning, streaming: false },
        blocks: [
          ...turn.blocks,
          {
            kind: 'action',
            id: `b${turn.blocks.length}`,
            name: event.name,
            // The reducer's own account, not ours. It states what actually
            // happened, which is not always what was asked — a clamped resize
            // reports the size it applied.
            summary: event.summary,
            ok: event.ok,
          },
        ],
      }
    case 'done':
      return { ...turn, status: 'done', reasoning: null }
    case 'error':
      return { ...turn, status: 'error', reasoning: null, error: event.message }
  }
}

export const useAgentStore = create<AgentStore>((set, get) => ({
  turns: [],
  activeTurnId: null,
  turnSeq: 0,

  beginTurn: (instruction) => {
    const id = `turn_${get().turnSeq + 1}`
    set((state) => ({
      turnSeq: state.turnSeq + 1,
      activeTurnId: id,
      turns: [
        ...state.turns,
        { id, instruction, blocks: [], status: 'sending', reasoning: null, error: null },
      ],
    }))
    return id
  },

  ingest: (event) => {
    if (event.type === 'workspace') {
      // Straight through, per tool call, unbatched. Batching these to the end
      // of the turn is exactly the failure to avoid: a desk that snaps
      // into place after the agent stops talking, instead of moving under the
      // sentence that explains it.
      useWorkspaceStore.getState().replaceWorkspace(event.workspace)
      return
    }

    set((state) => {
      const turn = state.turns.find((t) => t.id === event.turnId)
      // An event for a turn this renderer never opened is stale — a leftover
      // from a reload, or a turn already cleared. Dropping it beats
      // materialising a turn with no instruction attached to it.
      if (!turn) return state

      const next = applyEvent(turn, event)
      if (next === turn) return state

      return {
        turns: state.turns.map((t) => (t.id === turn.id ? next : t)),
        activeTurnId:
          isTerminal(next.status) && state.activeTurnId === turn.id ? null : state.activeTurnId,
      }
    })
  },

  cancelTurn: (turnId) => {
    set((state) => {
      const turn = state.turns.find((t) => t.id === turnId)
      if (!turn || isTerminal(turn.status)) return state
      return {
        turns: state.turns.map((t) =>
          t.id === turnId ? { ...t, status: 'cancelled', reasoning: null } : t,
        ),
        activeTurnId: state.activeTurnId === turnId ? null : state.activeTurnId,
      }
    })
  },


  reset: () => set({ turns: [], activeTurnId: null, turnSeq: 0 }),
}))
