// The agent rail, against a stubbed bridge.
//
// There is no network here and no key: `stubBridge` is the whole of
// `window.api.agent`, and the event stream is driven by hand so the tests can
// assert the thing that actually matters — that a turn LOOKS right while it is
// still happening, not only once it has finished.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRef } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { AgentEvent, AgentSendRequest, AgentSendResult } from '@shared/agent-events'
import { createWorkspace } from '@shared/workspace'
import { AgentPanel } from './AgentPanel'
import { useAgentStore } from '../../stores/agentStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'

const PRISTINE = useWorkspaceStore.getState().workspace

interface Harness {
  send: ReturnType<typeof vi.fn>
  cancel: ReturnType<typeof vi.fn>
  /** Push an event down the channel main would have used. */
  emit: (event: AgentEvent) => void
  /** Settle the in-flight `send` call, as main's handler eventually does. */
  settle: (result?: AgentSendResult) => void
}

/**
 * The bridge, stubbed at the same seam the preload attaches to.
 *
 * `send` deliberately returns a promise that never resolves on its own: a real
 * turn is a stream of events with the promise arriving last, and a stub that
 * resolved immediately would let a test pass that only ever sees the finished
 * state.
 */
function stubBridge(options: { loop?: boolean } = {}): Harness {
  const listeners: ((event: AgentEvent) => void)[] = []
  let resolveSend: ((result: AgentSendResult) => void) | null = null

  const send = vi.fn(
    (_request: AgentSendRequest) =>
      new Promise<AgentSendResult>((resolve) => {
        resolveSend = resolve
      }),
  )
  const cancel = vi.fn(async () => undefined)

  function onEvent(listener: (event: AgentEvent) => void): () => void {
    listeners.push(listener)
    return () => {
      listeners.splice(listeners.indexOf(listener), 1)
    }
  }

  // `loop: false` is today's production shape: the key channels are on the
  const loop = options.loop === false ? {} : { send, cancel, onEvent }

  Reflect.set(globalThis, 'api', { agent: { ...loop } })

  return {
    send,
    cancel,
    emit: (event) => {
      act(() => {
        for (const listener of [...listeners]) listener(event)
      })
    },
    settle: (result = { ok: true, results: [] }) => {
      act(() => resolveSend?.(result))
    },
  }
}

async function mount(): Promise<void> {
  render(<AgentPanel />)
  await act(async () => undefined)
}

async function instruct(text: string): Promise<void> {
  fireEvent.change(screen.getByTestId('agent-input'), { target: { value: text } })
  fireEvent.submit(screen.getByTestId('agent-composer'))
  await act(async () => undefined)
}

function turnStatus(id = 'turn_1'): string | null {
  return screen.getByTestId(`agent-turn-${id}`).getAttribute('data-status')
}

function input(): HTMLTextAreaElement {
  const el = screen.getByTestId('agent-input')
  if (!(el instanceof HTMLTextAreaElement)) throw new Error('composer is not a textarea')
  return el
}

beforeEach(() => {
  useAgentStore.getState().reset()
  useWorkspaceStore.getState().replaceWorkspace(PRISTINE)
})

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'api')
  vi.restoreAllMocks()
})

/* ── The key gate ───────────────────────────────────────────────────────── */

/* ── A turn, as it happens ──────────────────────────────────────────────── */

describe('a turn', () => {
  it('sends the instruction with the desk the renderer currently holds', async () => {
    const bridge = stubBridge()
    await mount()
    await instruct("I'm worried about a BTC squeeze")

    expect(bridge.send).toHaveBeenCalledTimes(1)
    const request = bridge.send.mock.calls[0][0] as AgentSendRequest
    expect(request.message).toBe("I'm worried about a BTC squeeze")
    expect(request.turnId).toBe('turn_1')
    expect(request.workspace.id).toBe(PRISTINE.id)
  })

  it('renders deltas as they arrive, in order, before the turn ends', async () => {
    const bridge = stubBridge()
    await mount()
    await instruct('squeeze')

    bridge.emit({ type: 'started', turnId: 'turn_1' })
    bridge.emit({ type: 'text', turnId: 'turn_1', delta: "I've added BTC " })
    expect(screen.getByTestId('agent-turn-turn_1').textContent).toContain("I've added BTC")

    bridge.emit({ type: 'text', turnId: 'turn_1', delta: 'open interest and funding' })
    expect(screen.getByTestId('agent-turn-turn_1').textContent).toContain(
      "I've added BTC open interest and funding",
    )
    // Still in flight — the narration is on screen well before `done`.
    expect(turnStatus()).toBe('streaming')
  })

  it('fills the pre-narration silence with streamed reasoning', async () => {
    const bridge = stubBridge()
    await mount()
    await instruct('compare ETH')

    bridge.emit({ type: 'started', turnId: 'turn_1' })
    // Before this landed the rail said "(working)" for the whole gap — ten of
    // a twelve-second turn on a live end-to-end run's second instruction.
    expect(screen.getByTestId('agent-thinking-turn_1')).toBeTruthy()

    bridge.emit({ type: 'thinking', turnId: 'turn_1', delta: 'Pinning the BTC windows first' })
    expect(screen.getByTestId('agent-reasoning-turn_1').textContent).toContain(
      'Pinning the BTC windows first',
    )
    expect(screen.queryByTestId('agent-thinking-turn_1')).toBeNull()
    expect(turnStatus()).toBe('streaming')
  })

  it('replaces reasoning with the answer instead of stacking one on the other', async () => {
    const bridge = stubBridge()
    await mount()
    await instruct('compare ETH')

    bridge.emit({ type: 'thinking', turnId: 'turn_1', delta: 'I should pin the BTC windows' })
    bridge.emit({ type: 'text', turnId: 'turn_1', delta: 'Pinned your BTC windows and added ETH' })

    const turn = screen.getByTestId('agent-turn-turn_1')
    expect(turn.textContent).toContain('Pinned your BTC windows and added ETH')
    // A plan left standing beside the outcome reads as a second, contradictory
    // account of the same turn.
    expect(screen.queryByTestId('agent-reasoning-turn_1')).toBeNull()
    expect(turn.textContent).not.toContain('I should pin the BTC windows')
  })

  it('keeps the thought on screen while the calls it explains land', async () => {
    const bridge = stubBridge()
    await mount()
    await instruct('compare ETH')

    bridge.emit({ type: 'thinking', turnId: 'turn_1', delta: 'Pinning the incumbents first' })
    bridge.emit({
      type: 'tool',
      turnId: 'turn_1',
      name: 'compare_symbol',
      summary: 'Pinned 5 window(s) to BTC',
      ok: true,
    })
    // The summary and the call it explains arrive together off the wire, so
    // clearing here would show the thought for one frame and take it back.
    expect(screen.getByTestId('agent-reasoning-turn_1').textContent).toContain(
      'Pinning the incumbents first',
    )
    expect(screen.getAllByTestId('agent-action')).toHaveLength(1)
  })

  it('does not leave a thought on screen after the turn ends', async () => {
    const bridge = stubBridge()
    await mount()
    await instruct('compare ETH')

    bridge.emit({ type: 'thinking', turnId: 'turn_1', delta: 'weighing it up' })
    bridge.emit({ type: 'done', turnId: 'turn_1' })
    expect(screen.queryByTestId('agent-reasoning-turn_1')).toBeNull()
  })

  it('keeps the user instruction and the reply side by side', async () => {
    stubBridge()
    await mount()
    await instruct("I'm worried about a BTC squeeze")

    const turn = screen.getByTestId('agent-turn-turn_1')
    expect(turn.textContent).toContain("I'm worried about a BTC squeeze")
    expect(turn.textContent).toContain('You')
    expect(turn.textContent).toContain('FinSpace')
  })

  it('shows each tool call as a line, quoting the reducer, not us', async () => {
    const bridge = stubBridge()
    await mount()
    await instruct('squeeze')

    bridge.emit({
      type: 'tool',
      turnId: 'turn_1',
      name: 'create_window',
      summary: 'Created derivatives window win_4 for BTC',
      ok: true,
    })

    const chips = screen.getAllByTestId('agent-action')
    expect(chips).toHaveLength(1)
    expect(chips[0].textContent).toContain('create_window')
    expect(chips[0].textContent).toContain('Created derivatives window win_4 for BTC')
    expect(chips[0].getAttribute('data-ok')).toBe('true')
  })

  it('shows a REJECTED tool call rather than swallowing it', async () => {
    const bridge = stubBridge()
    await mount()
    await instruct('move the thing')

    bridge.emit({
      type: 'tool',
      turnId: 'turn_1',
      name: 'move_window',
      summary: 'No window with id "win_17".',
      ok: false,
    })

    const chip = screen.getByTestId('agent-action')
    expect(chip.getAttribute('data-ok')).toBe('false')
    expect(chip.textContent).toContain('move_window')
    expect(chip.textContent).toContain('win_17')
  })

  it('interleaves chips with narration in arrival order', async () => {
    const bridge = stubBridge()
    await mount()
    await instruct('squeeze')

    bridge.emit({ type: 'text', turnId: 'turn_1', delta: 'Adding funding' })
    bridge.emit({
      type: 'tool',
      turnId: 'turn_1',
      name: 'create_window',
      summary: 'Added derivatives',
      ok: true,
    })
    bridge.emit({ type: 'text', turnId: 'turn_1', delta: 'and arranging the desk' })

    const text = screen.getByTestId('agent-turn-turn_1').textContent ?? ''
    expect(text.indexOf('Adding funding')).toBeLessThan(text.indexOf('create_window'))
    expect(text.indexOf('create_window')).toBeLessThan(text.indexOf('and arranging the desk'))
  })

  it('rearranges the desk mid-turn, once per tool call', async () => {
    const bridge = stubBridge()
    await mount()
    await instruct('squeeze')

    bridge.emit({
      type: 'workspace',
      turnId: 'turn_1',
      workspace: createWorkspace({ id: 'ws_mid', name: 'Squeeze watch' }),
    })

    // Before `done`: the whole point is that the desk moves while the agent is
    // still talking.
    expect(useWorkspaceStore.getState().workspace.id).toBe('ws_mid')
    expect(turnStatus()).not.toBe('done')
  })

  it('surfaces a failed turn in the transcript', async () => {
    const bridge = stubBridge()
    await mount()
    await instruct('squeeze')

    bridge.emit({ type: 'error', turnId: 'turn_1', message: 'the model refused the tool schema' })

    expect(screen.getByTestId('agent-error-turn_1').textContent).toContain(
      'the model refused the tool schema',
    )
  })
})

/* ── The composer ───────────────────────────────────────────────────────── */

describe('composer', () => {
  it('locks while a turn is in flight and releases when it settles', async () => {
    const bridge = stubBridge()
    await mount()
    await instruct('squeeze')

    expect(input().disabled).toBe(true)
    expect(screen.getByTestId('agent-cancel')).toBeTruthy()
    expect(screen.queryByTestId('agent-send')).toBeNull()
    expect(screen.getByTestId('agent-status').textContent).toBe('working')

    bridge.emit({ type: 'done', turnId: 'turn_1' })

    expect(input().disabled).toBe(false)
    expect(screen.getByTestId('agent-send')).toBeTruthy()
    expect(screen.queryByTestId('agent-cancel')).toBeNull()
  })

  it('sends on enter, and does not on shift+enter', async () => {
    const bridge = stubBridge()
    await mount()

    fireEvent.change(input(), { target: { value: 'first line' } })
    fireEvent.keyDown(input(), { key: 'Enter', shiftKey: true })
    await act(async () => undefined)
    expect(bridge.send).not.toHaveBeenCalled()

    fireEvent.keyDown(input(), { key: 'Enter' })
    await act(async () => undefined)
    expect(bridge.send).toHaveBeenCalledTimes(1)
  })

  it('sends from the button too', async () => {
    const bridge = stubBridge()
    await mount()

    fireEvent.change(input(), { target: { value: 'build me a BTC desk' } })
    fireEvent.click(screen.getByTestId('agent-send'))
    await act(async () => undefined)

    expect(bridge.send).toHaveBeenCalledTimes(1)
  })

  it('refuses to open a turn on an empty instruction', async () => {
    const bridge = stubBridge()
    await mount()

    fireEvent.change(input(), { target: { value: '   ' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await act(async () => undefined)

    expect(bridge.send).not.toHaveBeenCalled()
    expect(useAgentStore.getState().turns).toHaveLength(0)
  })

  it('clears itself so the next instruction starts empty', async () => {
    stubBridge()
    await mount()
    await instruct('squeeze')

    expect(input().value).toBe('')
  })

  it('stops a turn, tells main, and hands the composer back', async () => {
    const bridge = stubBridge()
    await mount()
    await instruct('squeeze')

    fireEvent.click(screen.getByTestId('agent-cancel'))
    await act(async () => undefined)

    expect(bridge.cancel).toHaveBeenCalledWith('turn_1')
    expect(turnStatus()).toBe('cancelled')
    expect(input().disabled).toBe(false)
  })

  it('settles the turn from the send result when no terminal event arrives', async () => {
    const bridge = stubBridge()
    await mount()
    await instruct('squeeze')

    bridge.settle({ ok: false, error: 'anthropic returned 429', results: [] })

    await waitFor(() =>
      expect(screen.getByTestId('agent-error-turn_1').textContent).toContain('429'),
    )
    expect(useAgentStore.getState().activeTurnId).toBeNull()
  })

  it('offers no composer at all when the bridge is not attached', async () => {
    stubBridge({ loop: false })
    await mount()

    // Better than a composer that fails on submit: an instruction the app
    // cannot send should not be typeable in the first place.
    expect(screen.queryByTestId('agent-composer')).toBeNull()
    expect(screen.getByTestId('agent-no-bridge').textContent).toContain('not attached')
    expect(screen.getByTestId('agent-status').textContent).toBe('no bridge')
  })
})

/* ── The empty rail ─────────────────────────────────────────────────────── */

describe('empty state', () => {
  it('encourages the instruction instead of apologising for having none', async () => {
    stubBridge()
    await mount()

    const text = screen.getByTestId('agent-transcript').textContent ?? ''
    expect(text).toContain('BTC perpetuals workspace')
    expect(text.toLowerCase()).not.toMatch(/sorry|oops|unfortunately|no messages/)
  })
})

/* ─────────────────────────────────────────────────────────────────────────
   `Ctrl+Enter` needs a handle on the textarea. The cheap way to
   get one is `document.querySelector('[data-testid="agent-input"]')`, which
   works today and keeps working — and quietly makes a test id load-bearing in
   production, which is how test ids stop being safe to rename. So the panel
   threads a real ref through to the `Composer`, and this is the assertion that
   it arrives.                                                              */
describe('the composer ref', () => {
  it('reaches the textarea, so the app can put the cursor in it', async () => {
    stubBridge()
    const ref = createRef<HTMLTextAreaElement>()
    render(<AgentPanel composerRef={ref} />)
    await act(async () => undefined)

    expect(ref.current).toBe(screen.getByTestId('agent-input'))

    act(() => ref.current?.focus())
    expect(document.activeElement).toBe(screen.getByTestId('agent-input'))
  })
})
