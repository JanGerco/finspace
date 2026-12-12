// The transcript store, tested as what it is: a projection of an ordered event
// stream. Every case here is about ORDER or about a fact the UI must not lose —
// a failed tool call, a turn that settles twice, an event for a turn that is
// not ours.

import { beforeEach, describe, expect, it } from 'vitest'
import type { AgentEvent } from '@shared/agent-events'
import { createWorkspace } from '@shared/workspace'
import { useAgentStore } from '../../stores/agentStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'

const PRISTINE = useWorkspaceStore.getState().workspace

function ingest(...events: AgentEvent[]): void {
  for (const event of events) useAgentStore.getState().ingest(event)
}

function turn(id: string) {
  const found = useAgentStore.getState().turns.find((t) => t.id === id)
  if (!found) throw new Error(`no turn ${id}`)
  return found
}

beforeEach(() => {
  useAgentStore.getState().reset()
  useWorkspaceStore.getState().replaceWorkspace(PRISTINE)
})

describe('turn lifecycle', () => {
  it('opens a turn holding the instruction verbatim', () => {
    const id = useAgentStore.getState().beginTurn('  I am worried about a BTC squeeze  ')
    expect(id).toBe('turn_1')
    expect(turn(id).instruction).toBe('  I am worried about a BTC squeeze  ')
    expect(turn(id).status).toBe('sending')
    expect(useAgentStore.getState().activeTurnId).toBe('turn_1')
  })

  it('numbers turns in the order they were sent', () => {
    useAgentStore.getState().beginTurn('one')
    useAgentStore.getState().beginTurn('two')
    expect(useAgentStore.getState().turns.map((t) => t.id)).toEqual(['turn_1', 'turn_2'])
  })

  it('releases the composer only when the turn settles', () => {
    const id = useAgentStore.getState().beginTurn('go')
    ingest({ type: 'started', turnId: id }, { type: 'text', turnId: id, delta: 'on it' })
    expect(useAgentStore.getState().activeTurnId).toBe(id)

    ingest({ type: 'done', turnId: id })
    expect(useAgentStore.getState().activeTurnId).toBeNull()
  })

  it('keeps the first terminal state — a done after an error does not erase it', () => {
    const id = useAgentStore.getState().beginTurn('go')
    ingest(
      { type: 'error', turnId: id, message: 'rate limited' },
      { type: 'done', turnId: id },
      { type: 'text', turnId: id, delta: 'ignored' },
    )
    expect(turn(id).status).toBe('error')
    expect(turn(id).error).toBe('rate limited')
    expect(turn(id).blocks).toHaveLength(0)
  })

  it('drops events for a turn this renderer never opened', () => {
    ingest({ type: 'text', turnId: 'turn_from_a_past_life', delta: 'hello' })
    expect(useAgentStore.getState().turns).toHaveLength(0)
  })
})

describe('narration', () => {
  it('concatenates deltas in arrival order into one block', () => {
    const id = useAgentStore.getState().beginTurn('go')
    ingest(
      { type: 'text', turnId: id, delta: "I've added " },
      { type: 'text', turnId: id, delta: 'BTC funding ' },
      { type: 'text', turnId: id, delta: 'beside your chart' },
    )
    expect(turn(id).blocks).toEqual([
      { kind: 'text', id: 'b0', text: "I've added BTC funding beside your chart" },
    ])
  })

  it('interleaves actions with narration instead of collecting them at the end', () => {
    const id = useAgentStore.getState().beginTurn('go')
    ingest(
      { type: 'text', turnId: id, delta: 'Adding funding' },
      { type: 'tool', turnId: id, name: 'create_window', summary: 'Added derivatives', ok: true },
      { type: 'text', turnId: id, delta: 'and moving your position into view' },
      { type: 'tool', turnId: id, name: 'arrange_workspace', summary: 'Rearranged 4', ok: true },
    )
    expect(turn(id).blocks.map((b) => b.kind)).toEqual(['text', 'action', 'text', 'action'])
    // A delta after an action opens a NEW block rather than reopening the old
    // one — otherwise the chip would end up quoting the wrong sentence.
    expect(turn(id).blocks[2]).toEqual({
      kind: 'text',
      id: 'b2',
      text: 'and moving your position into view',
    })
  })

  it("keeps a failed tool call, with the reducer's own account of it", () => {
    const id = useAgentStore.getState().beginTurn('go')
    ingest({
      type: 'tool',
      turnId: id,
      name: 'move_window',
      summary: 'No window with id "win_17".',
      ok: false,
    })
    expect(turn(id).blocks).toEqual([
      {
        kind: 'action',
        id: 'b0',
        name: 'move_window',
        summary: 'No window with id "win_17".',
        ok: false,
      },
    ])
  })
})

describe('reasoning', () => {
  it('accumulates thinking deltas into the provisional slot, not into a block', () => {
    const id = useAgentStore.getState().beginTurn('go')
    ingest(
      { type: 'thinking', turnId: id, delta: 'The user wants ETH beside BTC, ' },
      { type: 'thinking', turnId: id, delta: 'so the incumbents have to be pinned first.' },
    )
    expect(turn(id).reasoning).toEqual({
      text: 'The user wants ETH beside BTC, so the incumbents have to be pinned first.',
      streaming: true,
    })
    expect(turn(id).blocks).toHaveLength(0)
    expect(turn(id).status).toBe('streaming')
  })

  it('is replaced by narration, never appended behind it', () => {
    const id = useAgentStore.getState().beginTurn('go')
    ingest(
      { type: 'thinking', turnId: id, delta: 'I should pin the BTC windows' },
      { type: 'text', turnId: id, delta: 'Pinned your BTC windows' },
    )
    expect(turn(id).reasoning).toBeNull()
    expect(turn(id).blocks).toEqual([
      { kind: 'text', id: 'b0', text: 'Pinned your BTC windows' },
    ])
  })

  it('survives the tool call it explains — the two arrive in the same tick', () => {
    const id = useAgentStore.getState().beginTurn('go')
    ingest(
      { type: 'thinking', turnId: id, delta: 'A comparison, so compare_symbol' },
      { type: 'tool', turnId: id, name: 'compare_symbol', summary: 'Pinned 5', ok: true },
    )
    expect(turn(id).reasoning).toEqual({
      text: 'A comparison, so compare_symbol',
      streaming: false,
    })
    expect(turn(id).blocks.map((b) => b.kind)).toEqual(['action'])
  })

  it('starts a new thought after a tool call rather than gluing it to the old one', () => {
    const id = useAgentStore.getState().beginTurn('go')
    ingest(
      { type: 'thinking', turnId: id, delta: 'first thought' },
      { type: 'tool', turnId: id, name: 'get_workspace_state', summary: '6 window(s)', ok: true },
      { type: 'thinking', turnId: id, delta: 'second thought' },
    )
    expect(turn(id).reasoning).toEqual({ text: 'second thought', streaming: true })
  })

  it('starts a new thought after narration too', () => {
    const id = useAgentStore.getState().beginTurn('go')
    ingest(
      { type: 'thinking', turnId: id, delta: 'first thought' },
      { type: 'text', turnId: id, delta: 'Pinned them' },
      { type: 'thinking', turnId: id, delta: 'second thought' },
    )
    expect(turn(id).reasoning).toEqual({ text: 'second thought', streaming: true })
    expect(turn(id).blocks).toHaveLength(1)
  })

  it('leaves nothing provisional behind on a turn that settles mid-thought', () => {
    const id = useAgentStore.getState().beginTurn('go')
    ingest(
      { type: 'thinking', turnId: id, delta: 'halfway through working out' },
      { type: 'done', turnId: id },
    )
    expect(turn(id).reasoning).toBeNull()
  })

  it('leaves nothing provisional behind on a turn the user stopped', () => {
    const id = useAgentStore.getState().beginTurn('go')
    ingest({ type: 'thinking', turnId: id, delta: 'still deciding' })
    useAgentStore.getState().cancelTurn(id)
    expect(turn(id).reasoning).toBeNull()
    expect(turn(id).status).toBe('cancelled')
  })
})

describe('workspace events', () => {
  it('replaces the workspace in the one store that owns it', () => {
    const id = useAgentStore.getState().beginTurn('go')
    const next = createWorkspace({ id: 'ws_agent', name: 'Squeeze watch' })

    ingest({ type: 'workspace', turnId: id, workspace: next })

    expect(useWorkspaceStore.getState().workspace.id).toBe('ws_agent')
    expect(useWorkspaceStore.getState().workspace.name).toBe('Squeeze watch')
  })

  it('applies each one as it arrives rather than batching to the end of the turn', () => {
    const id = useAgentStore.getState().beginTurn('go')
    const seen: string[] = []
    const stop = useWorkspaceStore.subscribe((st) => seen.push(st.workspace.id))

    ingest(
      { type: 'workspace', turnId: id, workspace: createWorkspace({ id: 'ws_a' }) },
      { type: 'tool', turnId: id, name: 'create_window', summary: 'Added chart', ok: true },
      { type: 'workspace', turnId: id, workspace: createWorkspace({ id: 'ws_b' }) },
    )
    stop()

    expect(seen).toEqual(['ws_a', 'ws_b'])
  })

  it('leaves no copy of the workspace in the transcript', () => {
    const id = useAgentStore.getState().beginTurn('go')
    ingest({ type: 'workspace', turnId: id, workspace: createWorkspace({ id: 'ws_a' }) })
    expect(turn(id).blocks).toHaveLength(0)
  })
})

describe('cancellation', () => {
  it('settles the turn as stopped and frees the composer', () => {
    const id = useAgentStore.getState().beginTurn('go')
    ingest({ type: 'started', turnId: id })
    useAgentStore.getState().cancelTurn(id)

    expect(turn(id).status).toBe('cancelled')
    expect(useAgentStore.getState().activeTurnId).toBeNull()
  })

  it('does not un-settle a turn that already finished', () => {
    const id = useAgentStore.getState().beginTurn('go')
    ingest({ type: 'done', turnId: id })
    useAgentStore.getState().cancelTurn(id)
    expect(turn(id).status).toBe('done')
  })

  it('ignores late events for a stopped turn', () => {
    const id = useAgentStore.getState().beginTurn('go')
    useAgentStore.getState().cancelTurn(id)
    ingest({ type: 'text', turnId: id, delta: 'still talking' })
    expect(turn(id).blocks).toHaveLength(0)
    expect(turn(id).status).toBe('cancelled')
  })
})
