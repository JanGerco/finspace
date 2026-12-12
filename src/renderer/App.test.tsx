import type { AgentTitleRequest } from '@shared/agent-events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import App, { REFUSAL_MS, refusalWords } from './App'
import { useWorkspaceStore } from './stores/workspaceStore'
import { useAccountStore } from './stores/accountStore'
import { useAgentStore } from './stores/agentStore'
import { createWorkspace, deserializeWorkspace, toSerializable } from '@shared/workspace'
import { asSymbol } from '@shared/primitives'
import { setSymbolUniverse } from '@shared/symbol-universe'

const ADDR = '0x1234567890abcdef1234567890abcdef12345678'

/** No preload under the test renderer, so `window.api` is genuinely absent —
 *  which is also the case the shell has to survive if the bridge ever fails
 *  to attach. Nothing here stubs it. */

/**
 * Renders the shell and walks into the desk.
 *
 * A session now starts on home (see components/home/HomeView.tsx), and
 * everything below this line is about the desk — the grid, the rails, the top
 * bar's account corner. One click, in one place, rather than a home-shaped
 * preamble in forty tests.
 */
function renderDesk(): ReturnType<typeof render> {
  const result = render(<App />)
  fireEvent.click(screen.getByTestId('rail-nav-desk'))
  return result
}

describe('shell chrome', () => {
  it('renders the regions the rest of the app mounts into', () => {
    renderDesk()
    expect(screen.getByTestId('top-bar')).toBeTruthy()
    expect(screen.getByTestId('desk-sidebar')).toBeTruthy()
    expect(screen.getByTestId('workspace-region')).toBeTruthy()
    expect(screen.getByTestId('agent-rail')).toBeTruthy()
    expect(screen.getByTestId('status-bar')).toBeTruthy()
  })

  it('mounts the workspace grid into the region', () => {
    renderDesk()
    // The default desk is NOT empty (section 14 seeds a chart, stats and
    // the agent), so the region hosts the grid rather than the empty state.
    expect(screen.getByTestId('workspace-grid')).toBeTruthy()
  })

  it('carries the manual controls in both desk states', () => {
    const { unmount } = renderDesk()
    expect(screen.getByTestId('desk-bar')).toBeTruthy()
    unmount()

    // The desk you cannot build by hand is emptiest exactly when it is empty,
    // so the add control outlives the grid it sits above.
    useWorkspaceStore.getState().replaceWorkspace(createWorkspace({ name: 'bare' }))
    renderDesk()
    expect(screen.getByTestId('desk-bar')).toBeTruthy()
    expect(screen.queryByTestId('workspace-grid')).toBeNull()
  })

  it('makes the context chip the control for what the desk is pointed at', () => {
    renderDesk()
    const chip = screen.getByTestId('active-context')
    expect(chip.textContent).toContain('HYPERLIQUID')

    // The timeframe is settable; the venue is a fact, and offering to change it
    // would be a menu with one entry and a promise behind it.
    expect(screen.getByTestId('workspace-timeframe').getAttribute('aria-haspopup')).toBe('menu')

    // The symbol is settable exactly once, in the desk bar's flat row — the
    // chip no longer carries a second control over the same store call.
    expect(screen.queryByTestId('workspace-symbol')).toBeNull()
    expect(screen.getByTestId('symbol-switch')).toBeTruthy()
  })

  it('keeps the workspaces rail on both surfaces', () => {
    render(<App />)
    // Home, where it is the wall's index — and the desk, where it always was.
    expect(screen.getByTestId('home-view')).toBeTruthy()
    expect(screen.getByTestId('desk-sidebar')).toBeTruthy()

    fireEvent.click(screen.getByTestId('rail-nav-desk'))
    expect(screen.getByTestId('desk-sidebar')).toBeTruthy()
  })

  it('narrows the rail to a strip rather than removing it', () => {
    render(<App />)

    fireEvent.click(screen.getByTestId('rail-toggle'))
    expect(screen.queryByTestId('desk-sidebar')).toBeNull()

    // A column that vanishes takes the app's name, its navigation and every
    // quick action with it and leaves a bare edge — which reads as a window
    // you broke rather than one you narrowed.
    const strip = screen.getByTestId('lib-strip')
    expect(strip).toBeTruthy()
    expect(screen.getByTestId('rail-nav-home')).toBeTruthy()
    expect(screen.getByTestId('rail-nav-desk')).toBeTruthy()
    expect(screen.getByTestId('rail-search')).toBeTruthy()
    expect(screen.getByTestId('rail-new-group')).toBeTruthy()

    fireEvent.click(screen.getByTestId('rail-expand'))
    expect(screen.getByTestId('desk-sidebar')).toBeTruthy()
  })

  it('keeps the shell navigation reachable from the strip', () => {
    render(<App />)
    fireEvent.click(screen.getByTestId('rail-toggle'))

    fireEvent.click(screen.getByTestId('rail-nav-desk'))
    expect(screen.getByTestId('workspace-region')).toBeTruthy()
    expect(screen.getByTestId('lib-strip')).toBeTruthy()
  })

  it('takes a press on the strip search back to the open rail', () => {
    render(<App />)
    fireEvent.click(screen.getByTestId('rail-toggle'))

    // One gesture, two steps: the rail opens AND the cursor lands in the
    // field. Opening it and leaving somebody to find the box is half a
    // control.
    fireEvent.click(screen.getByTestId('rail-search'))
    expect(screen.getByTestId('desk-sidebar')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByTestId('lib-search'))
  })

  it('carries the window identity in the rail, not in a bar above it', () => {
    render(<App />)
    // Two left-hand corners — one with the mark, one with the list — is what
    // this replaced.
    expect(screen.getByTestId('desk-sidebar').textContent).toContain('FinSpace')
    expect(screen.getByTestId('top-bar').textContent).not.toContain('FinSpace')
  })

  it('offers no save on home, where there is no desk on screen', () => {
    render(<App />)

    // Both buttons mean "this desk". On home the store is still holding the
    // starter desk it was constructed with, so a press wrote a chart/tape/stats
    // desk the user never built — one new row, named FinSpace 2, per press.
    expect(screen.getByTestId('desk-sidebar')).toBeTruthy()
    expect(screen.queryByTestId('rail-action-save')).toBeNull()
    expect(screen.queryByTestId('rail-action-save-as-new')).toBeNull()

    // They come back with the desk they belong to.
    fireEvent.click(screen.getByTestId('rail-nav-desk'))
    expect(screen.getByTestId('rail-action-save')).toBeTruthy()
    expect(screen.getByTestId('rail-action-save-as-new')).toBeTruthy()
  })

  it('hides the agent rail, and gives it back from the same control', () => {
    renderDesk()
    expect(screen.getByTestId('agent-rail')).toBeTruthy()

    // 360px is the widest permanent thing in the window, and there are
    // stretches of work where the answer to "what do you want" is "nothing,
    // let me watch the tape".
    fireEvent.click(screen.getByTestId('agent-rail-toggle'))
    expect(screen.queryByTestId('agent-rail')).toBeNull()

    const toggle = screen.getByTestId('agent-rail-toggle')
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(toggle)
    expect(screen.getByTestId('agent-rail')).toBeTruthy()
  })

  it('closes the agent from the panel it is closing, not only from the corner', () => {
    renderDesk()
    // A control for a panel belongs on the panel. Hunting the far corner of
    // the window for the way to dismiss the thing under your cursor is why
    // nobody found the top-bar twin.
    fireEvent.click(screen.getByTestId('agent-hide'))
    expect(screen.queryByTestId('agent-rail')).toBeNull()
  })

  it('leaves a strip where the agent was, and takes the press to bring it back', () => {
    renderDesk()
    expect(screen.queryByTestId('agent-tab')).toBeNull()

    fireEvent.click(screen.getByTestId('agent-rail-toggle'))
    // A whole column disappearing without a trace at the edge it went from
    // reads as something you broke.
    const tab = screen.getByTestId('agent-tab')
    expect(tab.textContent).toContain('AGENT')

    fireEvent.click(tab)
    expect(screen.getByTestId('agent-rail')).toBeTruthy()
    expect(screen.queryByTestId('agent-tab')).toBeNull()
  })

  it('offers the agent toggle on the desk only, where the rail is', () => {
    render(<App />)
    // Home has no agent rail to hide, and a control for a column that is not
    // on screen is a control that does nothing.
    expect(screen.queryByTestId('agent-rail-toggle')).toBeNull()

    fireEvent.click(screen.getByTestId('rail-nav-desk'))
    expect(screen.getByTestId('agent-rail-toggle')).toBeTruthy()
  })

  it('closes the two rails independently — one gesture each, mirrored', () => {
    renderDesk()
    fireEvent.click(screen.getByTestId('agent-rail-toggle'))

    // The library is untouched by the agent's toggle, and vice versa.
    expect(screen.getByTestId('desk-sidebar')).toBeTruthy()
    fireEvent.click(screen.getByTestId('rail-toggle'))
    expect(screen.getByTestId('lib-strip')).toBeTruthy()
    expect(screen.queryByTestId('agent-rail')).toBeNull()

    fireEvent.click(screen.getByTestId('agent-rail-toggle'))
    expect(screen.getByTestId('agent-rail')).toBeTruthy()
    expect(screen.getByTestId('lib-strip')).toBeTruthy()
  })

  it('keeps the rail narrowed while you move between surfaces', () => {
    render(<App />)
    fireEvent.click(screen.getByTestId('rail-toggle'))

    fireEvent.click(screen.getByTestId('rail-nav-desk'))
    expect(screen.queryByTestId('desk-sidebar')).toBeNull()
    expect(screen.getByTestId('lib-strip')).toBeTruthy()
  })

  it('states the desk is empty without apologising for it', () => {
    // Reachable by closing every window - not the boot state any more.
    useWorkspaceStore.getState().replaceWorkspace(createWorkspace({ name: 'bare' }))
    renderDesk()
    const text = screen.getByTestId('workspace-region').textContent ?? ''
    expect(text.toLowerCase()).toContain('empty desk')
    expect(text.toLowerCase()).not.toMatch(/sorry|oops|nothing to see|unfortunately/)
  })
})

describe('account affordance', () => {
  it('offers to add an account, never to connect a wallet', () => {
    renderDesk()
    expect(screen.getByTestId('add-account-button').textContent).toBe('Add Hyperliquid account')
  })

  it('keeps the popover shut until it is asked for', () => {
    renderDesk()
    expect(screen.queryByTestId('account-popover')).toBeNull()
  })

  it('never asks for anything custodial, anywhere in the shell', () => {
    const { container } = renderDesk()
    fireEvent.click(screen.getByTestId('add-account-button'))
    const copy = (container.textContent ?? '').toLowerCase()
    expect(copy).toContain('public')
    for (const forbidden of ['connect wallet', 'private key', 'sign in with your wallet']) {
      expect(copy).not.toContain(forbidden)
    }
    // "no seed phrase", "no signatures" are the promises we DO make — so the
    // assertion is about asking for them, which would read as a prompt.
    expect(copy).not.toMatch(/enter your (seed|private key|mnemonic)/)
  })

  it('accepts a valid address and shows it truncated in the top bar', () => {
    renderDesk()
    fireEvent.click(screen.getByTestId('add-account-button'))
    fireEvent.change(screen.getByLabelText('Hyperliquid public address'), {
      target: { value: ADDR },
    })
    fireEvent.submit(screen.getByTestId('account-popover'))

    expect(screen.queryByTestId('account-popover')).toBeNull()
    const chip = screen.getByTestId('account-chip')
    expect(chip.textContent).toContain('0x1234')
    expect(chip.textContent).toContain('5678')
    expect(chip.getAttribute('title')).toBe(ADDR)
    expect(screen.getByTestId('add-account-button').textContent).toBe('Change account')
  })

  it('comes up connected when a previous session added an account', async () => {
    stubBridge({ account: ADDR })
    renderDesk()

    expect((await screen.findByTestId('account-chip')).getAttribute('title')).toBe(ADDR)
  })

  it('hands a pasted address to main, so it outlives this window', async () => {
    const api = stubBridge()
    renderDesk()
    fireEvent.click(screen.getByTestId('add-account-button'))
    fireEvent.change(screen.getByLabelText('Hyperliquid public address'), {
      target: { value: ADDR },
    })
    fireEvent.submit(screen.getByTestId('account-popover'))

    await waitFor(() => expect(api.account.setAddress).toHaveBeenCalledWith(ADDR))
    // Never into the desk: a saved workspace describes a layout, not a wallet.
    expect(JSON.stringify(useWorkspaceStore.getState().workspace)).not.toContain(ADDR)
  })

  it('refuses a malformed address and says what it expected', () => {
    renderDesk()
    fireEvent.click(screen.getByTestId('add-account-button'))
    const input = screen.getByLabelText('Hyperliquid public address')
    fireEvent.change(input, { target: { value: '0xnope' } })
    fireEvent.blur(input)

    expect(screen.getByRole('alert').textContent).toContain('40 hex characters')
    expect(screen.queryByTestId('account-chip')).toBeNull()
  })

  it('does not shout at a half-typed address before it is left alone', () => {
    renderDesk()
    fireEvent.click(screen.getByTestId('add-account-button'))
    fireEvent.change(screen.getByLabelText('Hyperliquid public address'), {
      target: { value: '0x12' },
    })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('closes on escape', () => {
    renderDesk()
    fireEvent.click(screen.getByTestId('add-account-button'))
    fireEvent.keyDown(screen.getByTestId('account-popover'), { key: 'Escape' })
    expect(screen.queryByTestId('account-popover')).toBeNull()
  })

  // The bug this pins: escape used to be a form handler, so it only worked
  // while focus was still inside the panel. One click on the desk and the
  // popover had no way out at all.
  it('closes on escape after focus has moved away from it', () => {
    renderDesk()
    fireEvent.click(screen.getByTestId('add-account-button'))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByTestId('account-popover')).toBeNull()
  })

  it('closes when you click anywhere else', () => {
    renderDesk()
    fireEvent.click(screen.getByTestId('add-account-button'))
    fireEvent.mouseDown(screen.getByTestId('workspace-region'))
    expect(screen.queryByTestId('account-popover')).toBeNull()
  })

  it('stays open while you are clicking inside it', () => {
    renderDesk()
    fireEvent.click(screen.getByTestId('add-account-button'))
    fireEvent.mouseDown(screen.getByLabelText('Hyperliquid public address'))
    expect(screen.getByTestId('account-popover')).toBeTruthy()
  })

  it('closes from its own dismiss button', () => {
    renderDesk()
    fireEvent.click(screen.getByTestId('add-account-button'))
    fireEvent.click(screen.getByTestId('account-popover-close'))
    expect(screen.queryByTestId('account-popover')).toBeNull()
  })

  // The anchor toggles, so the outside-click must ignore it — otherwise the
  // press closes the popover and the click that follows reopens it.
  it('closes, and stays closed, when the button that opened it is pressed again', () => {
    renderDesk()
    const button = screen.getByTestId('add-account-button')
    fireEvent.click(button)
    fireEvent.mouseDown(button)
    fireEvent.click(button)
    expect(screen.queryByTestId('account-popover')).toBeNull()
  })
})

/* ── Saved workspaces rail ──────────────────────────────────────────────── */

/** A stand-in for the preload bridge. Only the workspace half is real; the
 *  rest answers the shape the shell asks for and nothing more. */
type Bridge = Window['api']
type SavedRow = Awaited<ReturnType<Bridge['workspaces']['list']>>[number]
type SavedRecord = NonNullable<Awaited<ReturnType<Bridge['workspaces']['load']>>>
type SaveRequest = Parameters<Bridge['workspaces']['save']>[0]

/** One listing row. Unfiled and live, which is what every desk in this file
 *  is: the FILING — folders, archive, search — is the sidebar's own, and is
 *  covered in components/sidebar/DeskSidebar.test.tsx. */
function row(id: string, name: string, updatedAt: string): SavedRow {
  return { id, name, updatedAt, groupId: null, archivedAt: null }
}

function stubBridge(overrides: {
  list?: SavedRow[]
  load?: (id: string) => SavedRecord | null
  /** What the model answers when asked to name a desk. null is the normal
   *  "could not" outcome the rail has to survive. */
  title?: string | null
  /** What a previous session left in settings.json. */
  account?: string | null
} = {}) {
  const rows = overrides.list ?? []
  const groups: Awaited<ReturnType<Bridge['groups']['list']>> = []
  let remembered = overrides.account ?? null
  const api = {
    getPath: vi.fn(async () => 'C:/userData'),
    // The account is app state, so it comes from main and goes back to main —
    // it is deliberately not in any of the workspace bodies below.
    account: {
      getAddress: vi.fn(async () => remembered),
      setAddress: vi.fn(async (address: string | null) => {
        remembered = address
        return null
      }),
    },
    workspaces: {
      list: vi.fn(async () => [...rows]),
      load: vi.fn(async (id: string) => overrides.load?.(id) ?? null),
      // Main writes one file per id, so the stub keeps a listing that grows
      // the same way — otherwise a second save could not be told from an
      // overwrite, which is the whole thing under test below.
      save: vi.fn(async (req: SaveRequest) => {
        const summary = row(req.id, req.name, '2026-08-23T12:00:00.000Z')
        const at = rows.findIndex((row) => row.id === req.id)
        if (at >= 0) rows[at] = summary
        else rows.unshift(summary)
        return summary
      }),
      delete: vi.fn(async () => true),
      setGroup: vi.fn(async (id: string, groupId: string | null) => {
        const at = rows.findIndex((each) => each.id === id)
        if (at < 0) return null
        rows[at] = { ...rows[at], groupId }
        return rows[at]
      }),
      setArchived: vi.fn(async (id: string, archived: boolean) => {
        const at = rows.findIndex((each) => each.id === id)
        if (at < 0) return null
        rows[at] = { ...rows[at], archivedAt: archived ? '2026-08-23T12:00:00.000Z' : null }
        return rows[at]
      }),
      getLast: vi.fn(async () => null),
      setLast: vi.fn(async () => undefined),
    },
    // The library's folders. In-memory and minimal: these tests are about the
    // shell, and the tree's own rules are tested where they live.
    groups: {
      list: vi.fn(async () => [...groups]),
      create: vi.fn(async (req: { name: string; parentId?: string | null }) => {
        const made = {
          id: 'grp_' + (groups.length + 1),
          name: req.name,
          parentId: req.parentId ?? null,
          createdAt: '2026-08-23T12:00:00.000Z',
          archivedAt: null,
        }
        groups.push(made)
        return made
      }),
      update: vi.fn(async (req: { id: string; name?: string; parentId?: string | null }) => {
        const at = groups.findIndex((each) => each.id === req.id)
        if (at < 0) return null
        groups[at] = {
          ...groups[at],
          name: req.name ?? groups[at].name,
          parentId: req.parentId !== undefined ? req.parentId : groups[at].parentId,
        }
        return groups[at]
      }),
      setArchived: vi.fn(async () => 0),
      remove: vi.fn(async () => true),
    },
    agent: {
      send: vi.fn(async () => ({ ok: true, results: [] })),
      cancel: vi.fn(async () => undefined),
      onEvent: vi.fn(() => () => undefined),
      title: vi.fn(async (_request: AgentTitleRequest) => overrides.title ?? null),
    },
  }
  ;(window as unknown as { api: unknown }).api = api
  return api
}

function record(workspace: ReturnType<typeof createWorkspace>): SavedRecord {
  return {
    schemaVersion: 1,
    id: workspace.id,
    name: workspace.name,
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
    groupId: null,
    archivedAt: null,
    workspace: toSerializable(workspace),
  }
}

/** The workspace store is a module singleton, so a test that opens a saved
 *  desk would otherwise leave it open for every test after it. */
const PRISTINE_WORKSPACE = useWorkspaceStore.getState().workspace

/**
 * The venue listing the whole shell runs against, busiest first.
 *
 * The app reads the universe in three places these tests touch: the grammar
 * behind Ctrl+K, which will not read a word as a market until it can look one
 * up; the title contract, which recognises a ticker the same way; and the
 * pickers, whose rows are `commonSymbols`. Installed for the file because it is
 * ambient in the running app too — main fills it at boot — and a shell test
 * with none is testing the cold start, which has its own tests elsewhere.
 */
const UNIVERSE = ['BTC', 'ETH', 'SOL', 'HYPE', 'SUI', 'kPEPE']

beforeEach(() => {
  setSymbolUniverse(UNIVERSE)
  useWorkspaceStore.getState().replaceWorkspace(PRISTINE_WORKSPACE)
  // The account outlives every desk now, which is the point — and means a test
  // that adds one has to put it back the way it found it.
  useAccountStore.setState({ address: null, hydrated: false, error: null })
  useAgentStore.getState().reset()
})

/** Drives a whole turn through the agent store the way main's event stream
 *  does, so the title under test is read off a real transcript. */
function chatTurn(instruction: string, tool = 'create_window'): void {
  act(() => {
    const store = useAgentStore.getState()
    const turnId = store.beginTurn(instruction)
    store.ingest({ type: 'started', turnId })
    store.ingest({ type: 'tool', turnId, name: tool, summary: 'did it', ok: true })
    store.ingest({ type: 'done', turnId })
  })
}

afterEach(() => {
  setSymbolUniverse(null)
  delete (window as unknown as { api?: unknown }).api
})

describe('saved workspaces rail', () => {
  it('survives the bridge being absent instead of hanging on a loading state', async () => {
    renderDesk()
    // No preload at all — the rail must reach a settled, truthful state.
    expect(await screen.findByText(/no saved desks yet/i)).toBeTruthy()
  })

  it('lists saved desks newest-first as main returned them, with their age', async () => {
    stubBridge({
      list: [
        row('ws-a', 'BTC Squeeze Watch', new Date().toISOString()),
        row('ws-b', 'Morning Perps', '2026-01-02T00:00:00.000Z'),
      ],
    })
    renderDesk()

    const first = await screen.findByTestId('lib-desk-ws-a')
    expect(first.textContent).toContain('BTC Squeeze Watch')
    expect(first.textContent).toContain('now')
    expect(screen.getByTestId('lib-desk-ws-b').textContent).toContain('2026-01-02')

    const rail = screen.getByTestId('desk-sidebar')
    const order = [...rail.querySelectorAll('[data-testid^="lib-desk-"]')].map((el) =>
      el.getAttribute('data-testid'),
    )
    expect(order).toEqual(['lib-desk-ws-a', 'lib-desk-ws-b'])
  })

  it('opens a saved desk into the same store the grid and the agent use', async () => {
    const saved = createWorkspace({ id: 'ws-a', name: 'BTC Squeeze Watch' })
    stubBridge({
      list: [row('ws-a', 'BTC Squeeze Watch', saved.updatedAt)],
      load: () => record(saved),
    })
    renderDesk()

    fireEvent.click(await screen.findByTestId('lib-desk-ws-a'))

    await waitFor(() => expect(useWorkspaceStore.getState().workspace.id).toBe('ws-a'))
    expect(useWorkspaceStore.getState().workspace.name).toBe('BTC Squeeze Watch')
  })

  it('marks the open desk, and only that one', async () => {
    const saved = createWorkspace({ id: 'ws-a', name: 'BTC Squeeze Watch' })
    stubBridge({
      list: [
        row('ws-a', 'BTC Squeeze Watch', saved.updatedAt),
        row('ws-b', 'Morning Perps', saved.updatedAt),
      ],
      load: () => record(saved),
    })
    renderDesk()

    fireEvent.click(await screen.findByTestId('lib-desk-ws-a'))

    await waitFor(() =>
      expect(screen.getByTestId('lib-desk-ws-a').getAttribute('data-active')).toBe('true'),
    )
    expect(screen.getByTestId('lib-desk-ws-b').getAttribute('data-active')).toBe('false')
  })

  it('remembers which desk is open so the next boot can land on it', async () => {
    const saved = createWorkspace({ id: 'ws-a', name: 'BTC Squeeze Watch' })
    const api = stubBridge({
      list: [row('ws-a', 'BTC Squeeze Watch', saved.updatedAt)],
      load: () => record(saved),
    })
    renderDesk()

    fireEvent.click(await screen.findByTestId('lib-desk-ws-a'))
    await waitFor(() => expect(api.workspaces.setLast).toHaveBeenCalledWith('ws-a'))
  })

  it('keeps the account when another desk is opened', async () => {
    // The bug this whole arrangement exists to prevent: the address used to
    // live in workspace context, so loading a desk saved before it was pasted
    // replaced the account with nothing and the top bar fell back to "Add
    // Hyperliquid account".
    const saved = createWorkspace({ id: 'ws-a', name: 'BTC Squeeze Watch' })
    stubBridge({
      account: ADDR,
      list: [row('ws-a', 'BTC Squeeze Watch', saved.updatedAt)],
      load: () => record(saved),
    })
    renderDesk()
    await screen.findByTestId('account-chip')

    fireEvent.click(await screen.findByTestId('lib-desk-ws-a'))

    await waitFor(() =>
      expect(screen.getByTestId('lib-desk-ws-a').getAttribute('data-active')).toBe('true'),
    )
    expect(screen.getByTestId('account-chip').getAttribute('title')).toBe(ADDR)
    expect(screen.getByTestId('add-account-button').textContent).toBe('Change account')
  })

  it('adopts the address off a desk saved before the account left the workspace', async () => {
    const saved = createWorkspace({ id: 'ws-a', name: 'BTC Squeeze Watch' })
    const api = stubBridge({
      list: [row('ws-a', 'BTC Squeeze Watch', saved.updatedAt)],
      // A file written by the version that kept the wallet in context. It has
      // to open — and the account in it is worth more than the field is.
      load: () => ({
        ...record(saved),
        workspace: {
          schemaVersion: 1,
          workspace: { ...saved, context: { ...saved.context, accountAddress: ADDR } },
        },
      }),
    })
    renderDesk()

    fireEvent.click(await screen.findByTestId('lib-desk-ws-a'))

    expect((await screen.findByTestId('account-chip')).getAttribute('title')).toBe(ADDR)
    // Adopted means adopted: it is app state from here on, not a value that
    // has to be re-read off that desk every time.
    await waitFor(() => expect(api.account.setAddress).toHaveBeenCalledWith(ADDR))
    // And the desk itself came back without it, so re-saving cannot put it back.
    expect(useWorkspaceStore.getState().workspace.context).toEqual(saved.context)
  })

  it('says so rather than half-applying a body the reducer cannot read', async () => {
    stubBridge({
      list: [row('ws-a', 'BTC Squeeze Watch', '2026-08-23T12:00:00.000Z')],
      load: (id) => ({
        schemaVersion: 1,
        id,
        name: 'BTC Squeeze Watch',
        createdAt: '2026-08-23T12:00:00.000Z',
        updatedAt: '2026-08-23T12:00:00.000Z',
        groupId: null,
        archivedAt: null,
        // What a hand-edited or future-version file looks like from here.
        workspace: { schemaVersion: 99, workspace: { nonsense: true } },
      }),
    })
    const before = useWorkspaceStore.getState().workspace.id
    renderDesk()

    fireEvent.click(await screen.findByTestId('lib-desk-ws-a'))

    expect((await screen.findByRole('alert')).textContent).toContain('could not be read')
    expect(useWorkspaceStore.getState().workspace.id).toBe(before)
  })

  it('reports a row whose file has gone, and re-lists', async () => {
    const api = stubBridge({
      list: [row('ws-a', 'BTC Squeeze Watch', '2026-08-23T12:00:00.000Z')],
      load: () => null,
    })
    renderDesk()

    fireEvent.click(await screen.findByTestId('lib-desk-ws-a'))

    expect((await screen.findByRole('alert')).textContent).toContain('gone')
    await waitFor(() => expect(api.workspaces.list).toHaveBeenCalledTimes(2))
  })

  it('saves the desk on screen, and makes that saved desk the active one', async () => {
    const api = stubBridge()
    renderDesk()
    await screen.findByText(/no saved desks yet/i)

    fireEvent.click(screen.getByTestId('rail-action-save'))

    await waitFor(() => expect(api.workspaces.save).toHaveBeenCalledTimes(1))
    const saved = useWorkspaceStore.getState().workspace
    expect(api.workspaces.save).toHaveBeenCalledWith({
      id: saved.id,
      name: saved.name,
      // The body main persists is the reducer's OWN envelope, opaque to it.
      workspace: toSerializable(saved),
    })
    await waitFor(() => expect(api.workspaces.setLast).toHaveBeenCalledWith(saved.id))

    // The row it just wrote is the desk on screen, so the rail marks it.
    const row = await screen.findByTestId(`lib-desk-${saved.id}`)
    expect(row.getAttribute('data-active')).toBe('true')
  })

  it('writes a saved desk back to the row it came from', async () => {
    const api = stubBridge()
    renderDesk()
    await screen.findByText(/no saved desks yet/i)

    // The first press creates it — there is no row to write back to yet.
    fireEvent.click(screen.getByTestId('rail-action-save'))
    await waitFor(() => expect(api.workspaces.save).toHaveBeenCalledTimes(1))
    const created = useWorkspaceStore.getState().workspace
    await screen.findByTestId(`lib-desk-${created.id}`)

    act(() => useWorkspaceStore.getState().createWindow({ type: 'orderbook' }))
    fireEvent.click(screen.getByTestId('rail-action-save'))
    await waitFor(() => expect(api.workspaces.save).toHaveBeenCalledTimes(2))

    // One desk, one row, one name — this is what stops a wall filling up with
    // the same desk saved four times.
    const [first, second] = api.workspaces.save.mock.calls.map((call) => call[0])
    expect(second.id).toBe(first.id)
    expect(second.name).toBe(first.name)
    expect(useWorkspaceStore.getState().workspace.id).toBe(created.id)
    expect(screen.getAllByTestId(/^lib-desk-/)).toHaveLength(1)
    // And it carried the window the first save never saw.
    expect(countWindows(second.workspace)).toBe(countWindows(first.workspace) + 1)
  })

  it('has nothing to save once the desk matches the file', async () => {
    const api = stubBridge()
    renderDesk()
    await screen.findByText(/no saved desks yet/i)

    const button = screen.getByTestId('rail-action-save')
    expect(button.textContent).toBe('Save')

    fireEvent.click(button)
    await waitFor(() => expect(api.workspaces.save).toHaveBeenCalledTimes(1))

    // The desk on screen IS the file now, so there is no second save to make.
    // Pressing anyway used to rewrite identical bytes and stamp the row "now",
    // which walked an untouched desk back to the top of the wall.
    await waitFor(() => expect(screen.getByTestId('rail-action-save').textContent).toBe('Saved'))
    expect(screen.getByTestId('rail-action-save').hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByTestId('rail-action-save'))
    expect(api.workspaces.save).toHaveBeenCalledTimes(1)
  })

  it('arms the save again the moment the desk changes', async () => {
    const api = stubBridge()
    renderDesk()
    await screen.findByText(/no saved desks yet/i)

    fireEvent.click(screen.getByTestId('rail-action-save'))
    await waitFor(() => expect(screen.getByTestId('rail-action-save').textContent).toBe('Saved'))

    act(() => useWorkspaceStore.getState().createWindow({ type: 'orderbook' }))

    expect(screen.getByTestId('rail-action-save').textContent).toBe('Save')
    fireEvent.click(screen.getByTestId('rail-action-save'))
    await waitFor(() => expect(api.workspaces.save).toHaveBeenCalledTimes(2))
    const [, second] = api.workspaces.save.mock.calls.map((call) => call[0])
    expect(countWindows(second.workspace)).toBe(4)
  })

  it('opens a saved desk with nothing to write back', async () => {
    const saved = createWorkspace({ id: 'ws-a', name: 'BTC Squeeze Watch' })
    const api = stubBridge({
      list: [row('ws-a', 'BTC Squeeze Watch', saved.updatedAt)],
      load: () => record(saved),
    })
    renderDesk()

    fireEvent.click(await screen.findByTestId('lib-desk-ws-a'))

    // It came off disk unmodified — Save has nothing to do until the user does
    // something, and a desk that reads "Save" the second it opens is lying.
    await waitFor(() => expect(screen.getByTestId('rail-action-save').textContent).toBe('Saved'))
    fireEvent.click(screen.getByTestId('rail-action-save'))
    expect(api.workspaces.save).not.toHaveBeenCalled()
  })

  it('takes one desk from a double-click, not two', async () => {
    const api = stubBridge()
    renderDesk()
    await screen.findByText(/no saved desks yet/i)

    // Two presses inside one round-trip. Both used to read a listing without
    // the other's row in it, take the "not saved yet" branch, and fork — two
    // identical desks, both named "FinSpace".
    fireEvent.click(screen.getByTestId('rail-action-save'))
    fireEvent.click(screen.getByTestId('rail-action-save'))

    await waitFor(() => expect(screen.getAllByTestId(/^lib-desk-/)).toHaveLength(1))
    expect(api.workspaces.save).toHaveBeenCalledTimes(1)
  })

  it('takes one desk from a double-clicked save-as-new too', async () => {
    const api = stubBridge()
    renderDesk()
    await screen.findByText(/no saved desks yet/i)

    fireEvent.click(screen.getByTestId('rail-action-save-as-new'))
    fireEvent.click(screen.getByTestId('rail-action-save-as-new'))

    await waitFor(() => expect(screen.getAllByTestId(/^lib-desk-/)).toHaveLength(1))
    expect(api.workspaces.save).toHaveBeenCalledTimes(1)
  })

  it('adds a row per save-as-new instead of writing over the last one', async () => {
    const api = stubBridge()
    renderDesk()
    await screen.findByText(/no saved desks yet/i)

    fireEvent.click(screen.getByTestId('rail-action-save'))
    await waitFor(() => expect(api.workspaces.save).toHaveBeenCalledTimes(1))
    const first = useWorkspaceStore.getState().workspace

    // Keep working on the desk, then fork it — the point of the feature.
    act(() => useWorkspaceStore.getState().createWindow({ type: 'orderbook' }))
    fireEvent.click(screen.getByTestId('rail-action-save-as-new'))
    await waitFor(() => expect(api.workspaces.save).toHaveBeenCalledTimes(2))
    const second = useWorkspaceStore.getState().workspace

    expect(second.id).not.toBe(first.id)
    // Two desks in the rail need two names, or the user is picking by timestamp.
    expect(second.name).not.toBe(first.name)
    expect(await screen.findByTestId(`lib-desk-${first.id}`)).toBeTruthy()
    expect(await screen.findByTestId(`lib-desk-${second.id}`)).toBeTruthy()

    // And the second save carried the window the first one never saw.
    const firstSave = api.workspaces.save.mock.calls[0][0]
    const secondSave = api.workspaces.save.mock.calls[1][0]
    expect(countWindows(secondSave.workspace)).toBe(countWindows(firstSave.workspace) + 1)
  })

  it('names a saved desk after the chat request that built it', async () => {
    const api = stubBridge()
    renderDesk()
    await screen.findByText(/no saved desks yet/i)

    chatTurn('hey, can you show me BTC funding next to the book')
    fireEvent.click(screen.getByTestId('rail-action-save'))

    await waitFor(() => expect(api.workspaces.save).toHaveBeenCalledTimes(1))
    expect(api.workspaces.save.mock.calls[0][0].name).toBe('Show me BTC funding next to the book')

    // The desk on screen IS that saved desk, so it wears the name too.
    expect(useWorkspaceStore.getState().workspace.name).toBe(
      'Show me BTC funding next to the book',
    )
    expect((await screen.findByTestId('desk-sidebar')).textContent).toContain(
      'Show me BTC funding next to the book',
    )
  })

  it('gives each save the request that shaped it, not one name twice', async () => {
    const api = stubBridge()
    renderDesk()
    await screen.findByText(/no saved desks yet/i)

    chatTurn('build me a BTC squeeze desk')
    fireEvent.click(screen.getByTestId('rail-action-save'))
    await waitFor(() => expect(api.workspaces.save).toHaveBeenCalledTimes(1))

    chatTurn('add my positions underneath')
    fireEvent.click(screen.getByTestId('rail-action-save-as-new'))
    await waitFor(() => expect(api.workspaces.save).toHaveBeenCalledTimes(2))

    expect(api.workspaces.save.mock.calls.map((call) => call[0].name)).toEqual([
      'Build me a BTC squeeze desk',
      'Add my positions underneath',
    ])
  })

  it('numbers the second fork when the desk was not asked to change in between', async () => {
    const api = stubBridge()
    renderDesk()
    await screen.findByText(/no saved desks yet/i)

    chatTurn('build me a BTC squeeze desk')
    fireEvent.click(screen.getByTestId('rail-action-save'))
    await waitFor(() => expect(api.workspaces.save).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByTestId('rail-action-save-as-new'))
    await waitFor(() => expect(api.workspaces.save).toHaveBeenCalledTimes(2))

    expect(api.workspaces.save.mock.calls.map((call) => call[0].name)).toEqual([
      'Build me a BTC squeeze desk',
      'Build me a BTC squeeze desk 2',
    ])
  })

  it('replaces the saved name with the one the model wrote', async () => {
    const api = stubBridge({ title: 'BTC Funding Squeeze' })
    renderDesk()
    await screen.findByText(/no saved desks yet/i)

    chatTurn('hey, can you show me BTC funding next to the book')
    fireEvent.click(screen.getByTestId('rail-action-save'))

    await waitFor(() => expect(api.agent.title).toHaveBeenCalledTimes(1))
    const asked = api.agent.title.mock.calls[0][0]
    // The model gets the request verbatim and the desk that came out of it.
    expect(asked.instruction).toBe('hey, can you show me BTC funding next to the book')
    expect(asked.workspace.id).toBe(useWorkspaceStore.getState().workspace.id)

    // Saved twice under ONE id: the desk, then its better name.
    await waitFor(() => expect(api.workspaces.save).toHaveBeenCalledTimes(2))
    const [first, second] = api.workspaces.save.mock.calls.map((call) => call[0])
    expect(second.id).toBe(first.id)
    expect(second.name).toBe('BTC Funding Squeeze')

    // Envelope and body agree — a file that disagrees with its row reads as a
    // different desk the moment it is opened.
    const parsed = deserializeWorkspace(second.workspace)
    expect(parsed.ok && parsed.workspace.name).toBe('BTC Funding Squeeze')

    // And the desk on screen is that desk, so it wears the name too.
    await waitFor(() =>
      expect(useWorkspaceStore.getState().workspace.name).toBe('BTC Funding Squeeze'),
    )
    expect((await screen.findByTestId('desk-sidebar')).textContent).toContain('BTC Funding Squeeze')

    // And it is still SAVED. The rename runs through the reducer, so it stamps
    // the desk like any other change — without care that stamp reads as an
    // edit, and a desk the user has not touched since saving comes up asking
    // to be saved again, over a name they did not type.
    expect(screen.getByTestId('rail-action-save').textContent).toBe('Saved')
  })

  it('keeps the desk saved under the derived name when the model cannot title it', async () => {
    const api = stubBridge({ title: null })
    renderDesk()
    await screen.findByText(/no saved desks yet/i)

    chatTurn('show me BTC funding next to the book')
    fireEvent.click(screen.getByTestId('rail-action-save'))

    await waitFor(() => expect(api.agent.title).toHaveBeenCalledTimes(1))
    // No second write, no error, and the row keeps the name it was saved under.
    expect(api.workspaces.save).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(useWorkspaceStore.getState().workspace.name).toBe(
      'Show me BTC funding next to the book',
    )
  })

  it('survives a title bridge that rejects — the save already succeeded', async () => {
    const api = stubBridge()
    api.agent.title = vi.fn(async (_request: AgentTitleRequest) => {
      throw new Error('no handler registered for agent:title')
    })
    renderDesk()
    await screen.findByText(/no saved desks yet/i)

    chatTurn('show me BTC funding')
    fireEvent.click(screen.getByTestId('rail-action-save'))

    await waitFor(() => expect(api.agent.title).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(await screen.findByText('Show me BTC funding')).toBeTruthy()
  })

  it('does not ask for a title when no chat request built the desk', async () => {
    const api = stubBridge({ title: 'BTC Funding Squeeze' })
    renderDesk()
    await screen.findByText(/no saved desks yet/i)

    fireEvent.click(screen.getByTestId('rail-action-save'))

    await waitFor(() => expect(api.workspaces.save).toHaveBeenCalledTimes(1))
    expect(api.agent.title).not.toHaveBeenCalled()
  })

  it('numbers a model title that collides with a desk already in the rail', async () => {
    const api = stubBridge({
      list: [row('ws-a', 'BTC Funding Squeeze', '2026-08-23T12:00:00.000Z')],
      title: 'BTC Funding Squeeze',
    })
    renderDesk()
    await screen.findByTestId('lib-desk-ws-a')

    chatTurn('show me BTC funding')
    fireEvent.click(screen.getByTestId('rail-action-save'))

    await waitFor(() => expect(api.workspaces.save).toHaveBeenCalledTimes(2))
    expect(api.workspaces.save.mock.calls[1][0].name).toBe('BTC Funding Squeeze 2')
  })

  it('falls back to the desk name when nothing in the chat built it', async () => {
    const api = stubBridge()
    renderDesk()
    await screen.findByText(/no saved desks yet/i)

    const name = useWorkspaceStore.getState().workspace.name
    fireEvent.click(screen.getByTestId('rail-action-save'))

    await waitFor(() => expect(api.workspaces.save).toHaveBeenCalledTimes(1))
    expect(api.workspaces.save.mock.calls[0][0].name).toBe(name)
  })
})

/** The saved body is `unknown` at the bridge, which is the point — main never
 *  inspects it. The test does, once, to prove the second save is a later
 *  snapshot and not a re-write of the first. */
function countWindows(body: unknown): number {
  const parsed = deserializeWorkspace(body)
  if (!parsed.ok) throw new Error('saved body did not round-trip')
  return parsed.workspace.windows.length
}

/* ── A refused action (KNOWN-ISSUES 6) ────────────────────────────────────
   Driven through the store with REAL refusals rather than a hand-built
   ToolFailure: the value of this line is that it carries the reducer's own
   words, and a fixture failure would let the wording drift out from under it
   without a test noticing.                                                 */

describe('a refused manual action says so, and says why', () => {
  /** The rejection KNOWN-ISSUES 6 names: a window titled for an asset, released
   *  back to the desk. The title would become false the next time the desk
   *  moved, so the reducer refuses — and until now nothing said a word. */
  function refuseTitleRelease(): void {
    act(() => {
      const store = useWorkspaceStore.getState()
      store.replaceWorkspace(createWorkspace({ id: 'ws_refusal', name: 'refusal' }))
      store.createWindow({
        type: 'chart',
        title: 'BTC Chart',
        contextBinding: { symbol: asSymbol('BTC') },
      })
      const windowId = useWorkspaceStore.getState().workspace.windows[0]!.id
      store.setWindowContextBinding({ windowId, symbol: 'workspace' })
    })
  }

  it('names the offending word rather than saying the action failed', () => {
    renderDesk()
    refuseTitleRelease()

    const message = screen.getByTestId('refusal-message').textContent ?? ''
    // The specificity IS the feature: "BTC" is the word in the title that made
    // the change impossible, and a generic message would hide it.
    expect(message).toContain('BTC')
    expect(message).toMatch(/follows the workspace symbol/i)
    expect(screen.getByTestId('refusal-code').textContent).toContain('invalid arguments')
  })

  it('carries the field and the bound when the reducer named one', () => {
    renderDesk()
    act(() => {
      const store = useWorkspaceStore.getState()
      store.replaceWorkspace(createWorkspace({ id: 'ws_refusal_cfg', name: 'refusal' }))
      store.createWindow({ type: 'orderbook' })
      const windowId = useWorkspaceStore.getState().workspace.windows[0]!.id
      // Exactly what the header's new depth chip would submit if it ever
      // offered a value the schema refuses.
      store.configureWindow(windowId, { depth: 500 })
    })

    expect(screen.getByTestId('refusal-detail').textContent).toContain('depth')
  })

  it('announces it once, as an event rather than a standing condition', () => {
    renderDesk()
    refuseTitleRelease()
    // Not role="status": the outage line one row up is the standing condition,
    // and these two must not be read out the same way.
    expect(screen.getByTestId('refusal-line').getAttribute('role')).toBe('alert')
  })

  it('says nothing at all when the action was accepted', () => {
    renderDesk()
    act(() => {
      useWorkspaceStore.getState().createWindow({ type: 'chart' })
    })
    // A desk that announces every accepted action is noise. The desk is the
    // receipt.
    expect(screen.queryByTestId('refusal-line')).toBeNull()
    expect(useWorkspaceStore.getState().lastResult?.ok).toBe(true)
  })

  it('is silent before anything has happened', () => {
    renderDesk()
    expect(screen.queryByTestId('refusal-line')).toBeNull()
  })

  it('clears itself, and an accepted action clears it early', () => {
    vi.useFakeTimers()
    try {
      renderDesk()
      refuseTitleRelease()
      expect(screen.getByTestId('refusal-line')).toBeTruthy()

      act(() => {
        vi.advanceTimersByTime(REFUSAL_MS + 1)
      })
      expect(screen.queryByTestId('refusal-line')).toBeNull()

      refuseTitleRelease()
      expect(screen.getByTestId('refusal-line')).toBeTruthy()
      act(() => {
        useWorkspaceStore.getState().createWindow({ type: 'chart' })
      })
      // The successful action is itself the answer to the refused one.
      expect(screen.queryByTestId('refusal-line')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  /* Cross-track note N1, at the surface it actually broke. WorkspaceGrid calls
     resizeWindow from react-grid-layout's onResizeStop unconditionally, and
     that fires on a grab-and-release that changed no size. Before the fix this
     drew a line reading "do not report a resize" at somebody who had merely
     taken hold of a corner. The grid itself needs a measured width and so
     cannot mount here; this drives the same store call it makes. */
  it('says nothing when a corner is released at the size it was grabbed', () => {
    renderDesk()
    const window = useWorkspaceStore.getState().workspace.windows[0]
    const { w, h } = window.position

    act(() => {
      useWorkspaceStore.getState().resizeWindow(window.id, w, h)
    })

    expect(screen.queryByTestId('refusal-line')).toBeNull()
  })

  // The refusal is not gone, it is aimed. Keeping the model honest is the whole
  // reason it exists, and the agent door still gets it.
  it('but still announces one when the agent is refused the same no-op', () => {
    renderDesk()
    const window = useWorkspaceStore.getState().workspace.windows[0]
    const { w, h } = window.position

    act(() => {
      useWorkspaceStore.getState().applyAgentCall({
        name: 'resize_window',
        input: { windowId: window.id, w, h },
      })
    })

    expect(screen.getByTestId('refusal-line')).toBeTruthy()
    expect(screen.getByTestId('refusal-message').textContent).toContain(
      'do not report a resize',
    )
  })

  it('survives an agent event landing on top of it', () => {
    // `replaceWorkspace` nulls `lastResult` on every event main sends. Reading
    // that null as "the last thing succeeded" would erase the sentence
    // explaining why the user's own click did nothing, at the worst moment.
    renderDesk()
    refuseTitleRelease()
    act(() => {
      useWorkspaceStore
        .getState()
        .replaceWorkspace(useWorkspaceStore.getState().workspace)
    })
    expect(screen.queryByTestId('refusal-line')).toBeTruthy()
  })
})

describe('refusalWords', () => {
  it('lower-cases the code into the vocabulary of the strip it sits in', () => {
    expect(
      refusalWords({ ok: false, error: 'WINDOW_NOT_FOUND', message: 'gone' }).code,
    ).toBe('window not found')
  })

  it('leaves the detail empty when the reducer gave no issues', () => {
    expect(
      refusalWords({ ok: false, error: 'WINDOW_LIMIT_REACHED', message: 'full' }).detail,
    ).toBeNull()
  })
})

/* ── The command layer, reachable ──────────────────────────────────────────
   Everything below this line was true of four modules with 125 tests and
   FALSE of the running app until this wiring landed: no keystroke reached any
   of it. These tests are the difference — they press keys at `window` and
   read the desk, so they fail if the mounting is removed even though every
   module test would stay green.                                            */

/** A real keydown at the window, the way `useHotkeys` hears one. */
function press(init: KeyboardEventInit): void {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { ...init, cancelable: true, bubbles: true }))
  })
}

/** Type into the palette's input and read the rows it offers. */
function typeInPalette(text: string): void {
  fireEvent.change(screen.getByTestId('command-input'), { target: { value: text } })
}

function pressEnterInPalette(): void {
  fireEvent.keyDown(screen.getByTestId('command-palette'), { key: 'Enter' })
}

describe('Ctrl+K reaches the desk', () => {
  it('opens the palette, and Escape closes it', () => {
    renderDesk()
    expect(screen.queryByTestId('command-palette')).toBeNull()

    press({ code: 'KeyK', key: 'k', ctrlKey: true })
    expect(screen.getByTestId('command-palette')).toBeTruthy()

    press({ key: 'Escape' })
    expect(screen.queryByTestId('command-palette')).toBeNull()
  })

  it('switches the desk on a typed symbol, with no model in the loop', () => {
    renderDesk()
    const before = useWorkspaceStore.getState().workspace.context.symbol
    const other = before === 'ETH' ? 'SOL' : 'ETH'

    press({ code: 'KeyK', key: 'k', ctrlKey: true })
    typeInPalette(other.toLowerCase())
    pressEnterInPalette()

    expect(useWorkspaceStore.getState().workspace.context.symbol).toBe(other)
    // The palette closed on the success, and nothing was sent anywhere: there
    // is no turn, because there was no model.
    expect(screen.queryByTestId('command-palette')).toBeNull()
    expect(useAgentStore.getState().turns).toEqual([])
  })

  /* The retile decision, at the surface. A palette command is a hand acting,
     so `chart eth 4h` has to leave the desk looking like the toolbar's `+`
     did — not a new window beside a hole. */
  it('adds a pinned window and re-tiles the desk with no hole', () => {
    renderDesk()
    const before = useWorkspaceStore.getState().workspace.windows.length

    press({ code: 'KeyK', key: 'k', ctrlKey: true })
    typeInPalette('chart eth 4h')
    pressEnterInPalette()

    const windows = useWorkspaceStore.getState().workspace.windows
    expect(windows).toHaveLength(before + 1)

    const added = windows[windows.length - 1]!
    expect(added.type).toBe('chart')
    expect(added.config).toMatchObject({ symbol: 'ETH', timeframe: '4h' })
    // A hand added it, not the agent — the live half of the origin problem.
    expect(added.createdBy).toBe('user')

    // No hole: the desk covers every row it reaches, right across the grid.
    const rows = new Map<number, number>()
    for (const w of windows) {
      for (let y = w.position.y; y < w.position.y + w.position.h; y += 1) {
        rows.set(y, (rows.get(y) ?? 0) + w.position.w)
      }
    }
    for (const [, covered] of rows) expect(covered).toBe(12)
  })

  it('hands an unrecognised line to the agent, and opens the rail to show it', () => {
    renderDesk()
    fireEvent.click(screen.getByTestId('agent-hide'))
    expect(screen.queryByTestId('agent-rail')).toBeNull()

    press({ code: 'KeyK', key: 'k', ctrlKey: true })
    typeInPalette('what is funding doing overnight')
    pressEnterInPalette()

    // An instruction whose answer is invisible reads as nothing having
    // happened, so the rail comes back before the turn is opened.
    expect(screen.getByTestId('agent-rail')).toBeTruthy()
    expect(useAgentStore.getState().turns).toHaveLength(1)
    expect(useAgentStore.getState().turns[0]?.instruction).toBe('what is funding doing overnight')
  })

  /* The point of the origin rule, at the surface it is read on. The words
     have to be the user's: "do not report a resize" is an instruction to a
     language model and must never reach a person. */
  it('says so, in a person’s words, when a command changes nothing', () => {
    renderDesk()
    // A desk of one window, so tiling makes it the whole grid and "bigger"
    // genuinely has nowhere left to go.
    act(() => {
      useWorkspaceStore.getState().replaceWorkspace(
        createWorkspace({ id: 'ws_full', name: 'full' }),
      )
      useWorkspaceStore.getState().createWindow({ type: 'chart' })
    })
    const window = useWorkspaceStore.getState().workspace.windows[0]!
    expect(window.position).toMatchObject({ w: 12, h: 20 })
    act(() => {
      useWorkspaceStore.getState().focusWindow(window.id)
    })

    press({ code: 'KeyK', key: 'k', ctrlKey: true })
    typeInPalette('bigger')
    pressEnterInPalette()

    const refusal = screen.getByTestId('command-refusal')
    expect(refusal.textContent).toContain('already')
    expect(refusal.textContent).not.toContain('do not report')
    expect(refusal.textContent).not.toContain('resize_window')
    // And it stays open, so a refused command is never silent.
    expect(screen.getByTestId('command-palette')).toBeTruthy()
  })
})

describe('the direct hotkeys', () => {
  it('steps the desk timeframe on the bracket keys', () => {
    renderDesk()
    act(() => {
      useWorkspaceStore.getState().setWorkspaceContext({ timeframe: '15m' })
    })

    press({ key: ']', code: 'BracketRight' })
    expect(useWorkspaceStore.getState().workspace.context.timeframe).not.toBe('15m')
  })

  it('pins the focused window on P, and does nothing without one', () => {
    renderDesk()
    const window = useWorkspaceStore.getState().workspace.windows[0]!
    // Focus is view state and survives `replaceWorkspace` onto the same desk,
    // so a test that cares about NOT having one has to say so.
    act(() => {
      useWorkspaceStore.getState().focusWindow(null)
    })

    press({ code: 'KeyP', key: 'p' })
    expect(useWorkspaceStore.getState().workspace.windows[0]?.contextBinding).toEqual(
      window.contextBinding,
    )

    act(() => {
      useWorkspaceStore.getState().focusWindow(window.id)
    })
    press({ code: 'KeyP', key: 'p' })
    expect(useWorkspaceStore.getState().workspace.windows[0]?.contextBinding).not.toEqual(
      window.contextBinding,
    )
  })

  it('tiles on Ctrl+Shift+digit', () => {
    renderDesk()

    press({ code: 'Digit2', ctrlKey: true, shiftKey: true })

    // The layout the second template produces may or may not differ from the
    // one already on screen, so the assertion is that the CALL landed — which
    // is the thing the wiring is responsible for.
    const result = useWorkspaceStore.getState().lastResult
    expect(result?.ok).toBe(true)
    expect(result?.ok === true ? result.summary : '').toContain('Tiled')
  })

  /* The conflict worth naming. `Alt` is the drag-anywhere
     modifier and it `preventDefault`s bare presses; any Alt chord would flip
     the desk into grab-anywhere mode while it was held. No binding claims it,
     and this is where that stays true. */
  it('claims no chord that would put the desk into Alt-drag mode', () => {
    renderDesk()
    const before = useWorkspaceStore.getState().workspace.context.symbol

    press({ code: 'Digit2', ctrlKey: true, altKey: true })
    press({ code: 'KeyK', key: 'k', ctrlKey: true, altKey: true })
    press({ code: 'KeyP', key: 'p', altKey: true })

    expect(useWorkspaceStore.getState().workspace.context.symbol).toBe(before)
    expect(screen.queryByTestId('command-palette')).toBeNull()
  })

  /* The rail comes back first, for the same reason the palette's fall-through
     opens it: a cursor put into a box nobody can see is a keystroke that did
     nothing.

     The FOCUS half is asserted in `AgentPanel.test.tsx`, not here: there is no
     preload under this renderer, so `bridgeAttached` is false and the panel
     renders the "no bridge" line where the composer would be — there is no
     textarea in this tree to focus. */
  it('opens the agent rail on Ctrl+Enter', () => {
    renderDesk()
    fireEvent.click(screen.getByTestId('agent-hide'))
    expect(screen.queryByTestId('agent-rail')).toBeNull()

    press({ code: 'Enter', key: 'Enter', ctrlKey: true })

    expect(screen.getByTestId('agent-rail')).toBeTruthy()
  })

  it('lists the bindings on ? and takes them off again on Escape', () => {
    renderDesk()

    press({ key: '?', code: 'Slash', shiftKey: true })
    const sheet = screen.getByTestId('hotkey-help')
    expect(sheet.textContent).toContain('Ctrl+K')
    // Generated from the registry, so a binding cannot appear here without
    // being the key that actually fires.
    expect(sheet.textContent).toContain('Pin / release this window')

    press({ key: 'Escape' })
    expect(screen.queryByTestId('hotkey-help')).toBeNull()
  })

  it('is off on home, where there is no desk to command', () => {
    render(<App />)
    press({ code: 'KeyK', key: 'k', ctrlKey: true })
    expect(screen.queryByTestId('command-palette')).toBeNull()
  })
})
