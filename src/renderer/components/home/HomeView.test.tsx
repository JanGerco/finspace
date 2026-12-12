import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import App from '@/App'
import { createWorkspace, createDefaultWorkspace, toSerializable } from '@shared/workspace'
import type { Workspace } from '@shared/workspace'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useAccountStore } from '@/stores/accountStore'
import { useAgentStore } from '@/stores/agentStore'
import { asSymbol } from '@shared/primitives'
import { setSymbolUniverse } from '@shared/symbol-universe'

/* Home is the shell's first surface, so it is tested through the shell: what
   these assert is that the landing screen is wired to the same stores the desk
   is, which is a claim about the app and not about a component. */

const ADDR = '0x1234567890abcdef1234567890abcdef12345678'

interface BridgeOverrides {
  list?: { id: string; name: string; updatedAt: string }[]
  load?: (id: string) => unknown
  account?: string | null
}

function stubBridge(overrides: BridgeOverrides = {}) {
  const rows = overrides.list ?? []
  const saves: { id: string; name: string; workspace: unknown }[] = []
  let remembered = overrides.account ?? null
  const api = {
    getPath: vi.fn(async () => 'C:/userData'),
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
      save: vi.fn(async (req: { id: string; name: string; workspace: unknown }) => {
        saves.push(req)
        const summary = { id: req.id, name: req.name, updatedAt: '2026-08-24T12:00:00.000Z' }
        const at = rows.findIndex((row) => row.id === req.id)
        if (at >= 0) rows[at] = summary
        else rows.unshift(summary)
        return summary
      }),
      // Deleting really removes the row: the wall re-lists after every delete,
      // and a stub that always answers true would let a broken refresh pass.
      delete: vi.fn(async (id: string) => {
        const at = rows.findIndex((row) => row.id === id)
        if (at < 0) return false
        rows.splice(at, 1)
        return true
      }),
      getLast: vi.fn(async () => null),
      setLast: vi.fn(async () => undefined),
    },
    agent: {
      send: vi.fn(async () => ({ ok: true, results: [] })),
      cancel: vi.fn(async () => undefined),
      onEvent: vi.fn(() => () => undefined),
      title: vi.fn(async () => null),
    },
  }
  ;(window as unknown as { api: unknown }).api = api
  return Object.assign(api, { saves })
}

/** What main hands back for one saved desk. */
function record(workspace: Workspace): unknown {
  return {
    schemaVersion: 1,
    id: workspace.id,
    name: workspace.name,
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
    workspace: toSerializable(workspace),
  }
}

/** Three saved desks, one per asset, with names that sort differently from
 *  the order main lists them in — so a sort and a filter can be told apart. */
function stubWall() {
  const desks = [
    { id: 'ws-sol', name: 'SOL Intraday Tape', symbol: asSymbol('SOL') },
    { id: 'ws-btc', name: 'BTC Perpetual Desk', symbol: asSymbol('BTC') },
    { id: 'ws-eth', name: 'Morning ETH Look', symbol: asSymbol('ETH') },
  ]
  const bodies = new Map(
    desks.map((desk) => [
      desk.id,
      createDefaultWorkspace({ id: desk.id, name: desk.name, symbol: desk.symbol }),
    ]),
  )
  const api = stubBridge({
    list: desks.map((desk) => ({
      id: desk.id,
      name: desk.name,
      updatedAt: bodies.get(desk.id)!.updatedAt,
    })),
    load: (id) => {
      const body = bodies.get(id)
      return body ? record(body) : null
    },
  })
  return { api, desks, bodies }
}

/** How many windows a serialized body carries — for asserting a rename did
 *  not quietly rewrite the desk it renamed. */
function countWindows(body: unknown): number {
  const inner = (body as { workspace?: { windows?: unknown[] } }).workspace
  return inner?.windows?.length ?? 0
}

/** The desk names on the wall, in the order they are drawn. */
function wallNames(): string[] {
  return Array.from(document.querySelectorAll('.desk-card-name')).map(
    (node) => node.textContent ?? '',
  )
}

const PRISTINE_WORKSPACE = useWorkspaceStore.getState().workspace

/**
 * The venue listing, busiest first.
 *
 * The asset row is `commonSymbols(3)` and nothing else — it is a WINDOW onto
 * the universe now, not a copy of a constant — so a suite that installs none
 * renders an empty row and every assertion about a circle fails for the
 * uninteresting reason. BTC, ETH and SOL lead deliberately: this file's desks
 * are built on those three, and the row's cap is three, so what it draws is a
 * fact about the cap rather than about the alphabet.
 */
const UNIVERSE = ['BTC', 'ETH', 'SOL', 'HYPE', 'SUI', 'kPEPE']

beforeEach(() => {
  setSymbolUniverse(UNIVERSE)
  useWorkspaceStore.getState().replaceWorkspace(PRISTINE_WORKSPACE)
  useAccountStore.setState({ address: null, hydrated: false, error: null })
  useAgentStore.getState().reset()
})

afterEach(() => {
  setSymbolUniverse(null)
  delete (window as unknown as { api?: unknown }).api
})

describe('home', () => {
  it('is where a session starts — the desk is behind it, not under you', () => {
    render(<App />)
    expect(screen.getByTestId('home-view')).toBeTruthy()
    expect(screen.queryByTestId('workspace-region')).toBeNull()
    expect(screen.queryByTestId('agent-rail')).toBeNull()
  })

  it('asks the one question the app is organised around', () => {
    render(<App />)
    expect(screen.getByTestId('home-view').textContent).toContain('What are you trading today?')
  })

  it('goes to the desk and back without touching what is on it', () => {
    render(<App />)
    const before = useWorkspaceStore.getState().workspace

    fireEvent.click(screen.getByTestId('rail-nav-desk'))
    expect(screen.getByTestId('workspace-region')).toBeTruthy()
    expect(screen.queryByTestId('home-view')).toBeNull()

    fireEvent.click(screen.getByTestId('rail-nav-home'))
    expect(screen.getByTestId('home-view')).toBeTruthy()
    expect(useWorkspaceStore.getState().workspace).toBe(before)
  })

  it('sends an instruction and lands on the desk with the turn already open', async () => {
    const api = stubBridge()
    render(<App />)

    fireEvent.change(screen.getByLabelText('Agent instruction'), {
      target: { value: 'Show me BTC funding next to the book' },
    })
    fireEvent.submit(screen.getByTestId('agent-composer'))

    // The desk, because that is where the windows are about to appear.
    expect(screen.getByTestId('workspace-region')).toBeTruthy()
    const turns = useAgentStore.getState().turns
    expect(turns).toHaveLength(1)
    expect(turns[0]?.instruction).toBe('Show me BTC funding next to the book')
    await waitFor(() => expect(api.agent.send).toHaveBeenCalled())
  })

  it('starts a NEW desk from a description instead of sending it at whatever was open', async () => {
    // What the user hit: a saved desk from last month restored into the store,
    // home on screen in front of it, a sentence typed into the composer. The
    // agent read six windows it never built, found nothing to create and
    // rearranged them.
    const theirs = createDefaultWorkspace({ id: 'ws-btc', name: 'BTC Perpetual Desk' })
    useWorkspaceStore.getState().replaceWorkspace(theirs)
    const api = stubBridge()
    render(<App />)

    fireEvent.change(screen.getByLabelText('Agent instruction'), {
      target: { value: 'provide me with the full view of BTC that this app can provide' },
    })
    fireEvent.submit(screen.getByTestId('agent-composer'))

    // A different desk, and a bare one: what the agent's first
    // `get_workspace_state` reads has nothing on it to be already satisfied by.
    const workspace = useWorkspaceStore.getState().workspace
    expect(workspace.id).not.toBe('ws-btc')
    expect(workspace.windows).toEqual([])

    // And still sent, still on the desk, still mid-turn.
    expect(screen.getByTestId('workspace-region')).toBeTruthy()
    expect(useAgentStore.getState().turns).toHaveLength(1)
    await waitFor(() => expect(api.agent.send).toHaveBeenCalled())
  })

  it('leaves the desk it replaced on the wall — the file is what a saved desk is', async () => {
    const saved = createDefaultWorkspace({ id: 'ws-btc', name: 'BTC Perpetual Desk' })
    const api = stubBridge({
      list: [{ id: 'ws-btc', name: 'BTC Perpetual Desk', updatedAt: saved.updatedAt }],
      load: () => record(saved),
    })
    render(<App />)

    // Opened, walked back to home, described something else.
    fireEvent.click(await screen.findByTestId('desk-card-ws-btc'))
    await waitFor(() => expect(useWorkspaceStore.getState().workspace.id).toBe('ws-btc'))
    fireEvent.click(screen.getByTestId('rail-nav-home'))
    fireEvent.change(screen.getByLabelText('Agent instruction'), {
      target: { value: 'show me the ETH book' },
    })
    fireEvent.submit(screen.getByTestId('agent-composer'))

    expect(useWorkspaceStore.getState().workspace.windows).toEqual([])
    // Nothing was written and nothing was deleted: the card is still there,
    // still openable, still the desk it was.
    expect(api.workspaces.delete).not.toHaveBeenCalled()
    expect(api.saves).toEqual([])
    fireEvent.click(screen.getByTestId('rail-nav-home'))
    expect(await screen.findByTestId('desk-card-ws-btc')).toBeTruthy()
  })

  it('still opens a saved desk from its card, whole, when that is what was asked', async () => {
    const saved = createDefaultWorkspace({ id: 'ws-a', name: 'Morning Perps', symbol: asSymbol('ETH') })
    stubBridge({
      list: [{ id: 'ws-a', name: 'Morning Perps', updatedAt: saved.updatedAt }],
      load: () => record(saved),
    })
    render(<App />)

    fireEvent.click(await screen.findByTestId('desk-card-ws-a'))

    // The card is the way back to existing work, so it loads the body it was
    // saved with — id, name, context and every window — rather than the empty
    // desk the composer now starts.
    await waitFor(() => expect(useWorkspaceStore.getState().workspace.id).toBe('ws-a'))
    const workspace = useWorkspaceStore.getState().workspace
    expect(workspace.name).toBe('Morning Perps')
    expect(workspace.context.symbol).toBe('ETH')
    expect(workspace.windows.map((w) => w.type)).toEqual(saved.windows.map((w) => w.type))
    expect(screen.getByTestId('workspace-region')).toBeTruthy()
  })

  it('offers every asset the app supports, and marks the one the desk is on', () => {
    render(<App />)
    for (const symbol of ['BTC', 'ETH', 'SOL']) {
      expect(screen.getByTestId('home-asset-' + symbol)).toBeTruthy()
    }
    expect(screen.getByTestId('home-asset-BTC').getAttribute('data-active')).toBe('true')
    expect(screen.getByTestId('home-asset-SOL').getAttribute('data-active')).toBe('false')
  })

  it('points the desk at the asset you picked and takes you there', () => {
    render(<App />)
    fireEvent.click(screen.getByTestId('home-asset-SOL'))

    expect(useWorkspaceStore.getState().workspace.context.symbol).toBe('SOL')
    expect(screen.getByTestId('workspace-region')).toBeTruthy()
  })

  it('keeps the windows that are already on the desk — an asset is not a reset', () => {
    render(<App />)
    const before = useWorkspaceStore.getState().workspace.windows.map((w) => w.id)
    expect(before.length).toBeGreaterThan(0)

    fireEvent.click(screen.getByTestId('home-asset-ETH'))

    expect(useWorkspaceStore.getState().workspace.windows.map((w) => w.id)).toEqual(before)
  })

  it('furnishes an empty desk rather than dropping you on nothing', () => {
    useWorkspaceStore.getState().replaceWorkspace(createWorkspace({ name: 'bare' }))
    render(<App />)

    fireEvent.click(screen.getByTestId('home-asset-SOL'))

    const workspace = useWorkspaceStore.getState().workspace
    expect(workspace.windows.length).toBe(createDefaultWorkspace().windows.length)
    expect(workspace.context.symbol).toBe('SOL')
    expect(screen.getByTestId('workspace-grid')).toBeTruthy()
  })

  it('asks for the account in the open, and hands it to main', async () => {
    const api = stubBridge()
    render(<App />)

    fireEvent.change(screen.getByLabelText('Hyperliquid public address'), { target: { value: ADDR } })
    fireEvent.submit(screen.getByTestId('home-account-form'))

    await waitFor(() => expect(api.account.setAddress).toHaveBeenCalledWith(ADDR))
    expect(screen.getByTestId('home-account').textContent).toContain('0x1234')
  })

  it('never asks for anything custodial', () => {
    render(<App />)
    const copy = (screen.getByTestId('home-account').textContent ?? '').toLowerCase()
    expect(copy).toContain('public address only')
    expect(copy).not.toContain('connect wallet')
    expect(copy).not.toMatch(/enter your (seed|private key|mnemonic)/)
  })

  it('states the account it already has instead of asking twice', async () => {
    stubBridge({ account: ADDR })
    render(<App />)

    const block = await screen.findByTestId('home-account')
    await waitFor(() => expect(block.textContent).toContain('0x1234'))
    expect(screen.getByTestId('home-account-change')).toBeTruthy()
  })

  it('draws every saved desk as a card, in the shape it was saved in', async () => {
    const saved = createDefaultWorkspace({ id: 'ws-a', name: 'BTC Squeeze Watch' })
    stubBridge({
      list: [{ id: 'ws-a', name: 'BTC Squeeze Watch', updatedAt: saved.updatedAt }],
      load: () => record(saved),
    })
    render(<App />)

    const card = await screen.findByTestId('desk-card-ws-a')
    expect(card.textContent).toContain('BTC Squeeze Watch')

    // The picture is the layout itself, read off the saved body — one block
    // per window, carrying the type it was saved as.
    await waitFor(() =>
      expect(card.querySelectorAll('.thumb-win')).toHaveLength(saved.windows.length),
    )
    expect(card.querySelector('[data-window-type="chart"]')).toBeTruthy()
    expect(card.textContent).toContain(saved.windows.length + ' windows')
  })

  it('opens a desk from its card, and leaves home for it', async () => {
    const saved = createWorkspace({ id: 'ws-a', name: 'Morning Perps' })
    stubBridge({
      list: [{ id: 'ws-a', name: 'Morning Perps', updatedAt: saved.updatedAt }],
      load: () => record(saved),
    })
    render(<App />)

    fireEvent.click(await screen.findByTestId('desk-card-ws-a'))

    await waitFor(() => expect(useWorkspaceStore.getState().workspace.id).toBe('ws-a'))
    expect(screen.getByTestId('workspace-region')).toBeTruthy()
    expect(screen.queryByTestId('home-view')).toBeNull()
  })

  it('says nothing is saved only once it has looked', async () => {
    stubBridge({ list: [] })
    render(<App />)
    expect(await screen.findByText(/nothing saved yet/i)).toBeTruthy()
  })

  it('survives the bridge being absent instead of hanging on a loading state', async () => {
    render(<App />)
    expect(await screen.findByText(/nothing saved yet/i)).toBeTruthy()
  })

  it('counts the desks it is showing, and how many there are', async () => {
    stubWall()
    render(<App />)

    await screen.findByTestId('desk-card-ws-sol')
    expect(screen.getByTestId('home-desk-count').textContent).toBe('3')

    fireEvent.change(screen.getByTestId('home-filter-name'), { target: { value: 'tape' } })
    expect(screen.getByTestId('home-desk-count').textContent).toBe('1 of 3')
  })

  it('finds a desk by the part of its name you remember', async () => {
    stubWall()
    render(<App />)
    await screen.findByTestId('desk-card-ws-sol')

    fireEvent.change(screen.getByTestId('home-filter-name'), { target: { value: 'morning' } })

    expect(wallNames()).toEqual(['Morning ETH Look'])
  })

  it('filters the wall down to one asset', async () => {
    stubWall()
    render(<App />)
    // The bodies have to have landed, and the CHIP is what proves they have:
    // the chips are read off the desks now, not off the venue, so waiting for
    // the names only proves main's listing arrived — one round trip early.
    await waitFor(() => expect(wallNames()).toHaveLength(3))
    fireEvent.click(await screen.findByTestId('home-filter-asset-BTC'))

    await waitFor(() => expect(wallNames()).toEqual(['BTC Perpetual Desk']))
    expect(screen.getByTestId('home-filter-asset-BTC').getAttribute('aria-checked')).toBe('true')
  })

  it('counts a desk that pins an asset to one window as showing it', async () => {
    // A comparison desk: the workspace is on BTC, one window is pinned to ETH.
    const compare = createDefaultWorkspace({ id: 'ws-cmp', name: 'Compare ETH', symbol: asSymbol('BTC') })
    const pinned = {
      ...compare,
      windows: compare.windows.map((window, at) =>
        at === 0 ? { ...window, contextBinding: { symbol: asSymbol('ETH') } } : window,
      ),
    }
    // A second desk, on SOL, and it is what makes the negative case sayable at
    // all: the chips are derived from the desks on the wall, so a SOL chip
    // exists only because a SOL desk does. Without it there is nothing to click
    // that could return nothing.
    const solo = createDefaultWorkspace({ id: 'ws-sol', name: 'SOL Tape', symbol: asSymbol('SOL') })
    const bodies = new Map<string, Workspace>([
      ['ws-cmp', pinned],
      ['ws-sol', solo],
    ])
    stubBridge({
      list: [
        { id: 'ws-cmp', name: 'Compare ETH', updatedAt: compare.updatedAt },
        { id: 'ws-sol', name: 'SOL Tape', updatedAt: solo.updatedAt },
      ],
      load: (id) => {
        const body = bodies.get(id)
        return body ? record(body) : null
      },
    })
    render(<App />)
    await waitFor(() => expect(wallNames()).toEqual(['Compare ETH', 'SOL Tape']))

    // ETH is not the desk's own symbol — it is on one pinned window — and the
    // desk still counts as showing it. That is the whole claim.
    fireEvent.click(await screen.findByTestId('home-filter-asset-ETH'))
    await waitFor(() => expect(wallNames()).toEqual(['Compare ETH']))

    fireEvent.click(screen.getByTestId('home-filter-asset-SOL'))
    await waitFor(() => expect(wallNames()).toEqual(['SOL Tape']))
  })

  it('draws a chip only for an asset some desk is actually on', async () => {
    // The chips used to be `['all', ...SYMBOLS]`, which was the venue's list
    // because the venue's list was three. At several hundred markets they are
    // different lists, and this control filters a WALL — a chip for a market
    // nobody has built a desk on can only ever return an empty wall.
    stubWall()
    render(<App />)
    await waitFor(() => expect(wallNames()).toHaveLength(3))

    // BTC, ETH and SOL are what the three desks are on.
    await screen.findByTestId('home-filter-asset-BTC')
    expect(screen.getByTestId('home-filter-asset-ETH')).toBeTruthy()
    expect(screen.getByTestId('home-filter-asset-SOL')).toBeTruthy()
    // HYPE is listed by the venue and carried by no desk, so it draws nothing.
    expect(screen.queryByTestId('home-filter-asset-HYPE')).toBeNull()
  })

  it('orders the wall by name when asked, and by recency otherwise', async () => {
    stubWall()
    render(<App />)
    await waitFor(() => expect(wallNames()).toHaveLength(3))

    // As main listed them.
    expect(wallNames()).toEqual(['SOL Intraday Tape', 'BTC Perpetual Desk', 'Morning ETH Look'])

    fireEvent.click(screen.getByTestId('home-filter-sort'))
    fireEvent.click(await screen.findByText('Name'))

    expect(wallNames()).toEqual(['BTC Perpetual Desk', 'Morning ETH Look', 'SOL Intraday Tape'])
  })

  it('says when nothing matches, and offers the way back', async () => {
    stubWall()
    render(<App />)
    await waitFor(() => expect(wallNames()).toHaveLength(3))

    fireEvent.change(screen.getByTestId('home-filter-name'), { target: { value: 'zzz' } })
    expect(screen.getByTestId('home-no-match')).toBeTruthy()
    expect(wallNames()).toEqual([])

    fireEvent.click(screen.getByTestId('home-filter-clear'))
    expect(wallNames()).toHaveLength(3)
    expect(screen.queryByTestId('home-no-match')).toBeNull()
  })

  it('offers no filters until there is a wall to filter', async () => {
    stubBridge({ list: [] })
    render(<App />)
    await screen.findByText(/nothing saved yet/i)
    expect(screen.queryByTestId('home-filters')).toBeNull()
  })

  it('deletes one desk, after asking, and leaves the desk on screen alone', async () => {
    const { api } = stubWall()
    render(<App />)
    await waitFor(() => expect(wallNames()).toHaveLength(3))
    const onScreen = useWorkspaceStore.getState().workspace

    fireEvent.click(screen.getByTestId('desk-card-menu-ws-btc'))
    fireEvent.click(await screen.findByText('Delete'))

    // Asked, not done: the card says what it is about to do to itself.
    expect(api.workspaces.delete).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('desk-card-delete-confirm-ws-btc'))

    await waitFor(() => expect(api.workspaces.delete).toHaveBeenCalledWith('ws-btc'))
    await waitFor(() => expect(wallNames()).toHaveLength(2))
    expect(wallNames()).not.toContain('BTC Perpetual Desk')
    // What was deleted is the SAVED copy. The desk in the store is untouched.
    expect(useWorkspaceStore.getState().workspace).toBe(onScreen)
  })

  it('keeps the desk when the confirm is declined', async () => {
    const { api } = stubWall()
    render(<App />)
    await waitFor(() => expect(wallNames()).toHaveLength(3))

    fireEvent.click(screen.getByTestId('desk-card-menu-ws-btc'))
    fireEvent.click(await screen.findByText('Delete'))
    fireEvent.click(screen.getByTestId('desk-card-delete-cancel-ws-btc'))

    expect(api.workspaces.delete).not.toHaveBeenCalled()
    expect(wallNames()).toHaveLength(3)
    // And it is a card again, not a question.
    expect(screen.getByTestId('desk-card-ws-btc')).toBeTruthy()
  })

  it('selects several desks and deletes them in one go', async () => {
    const { api } = stubWall()
    render(<App />)
    await waitFor(() => expect(wallNames()).toHaveLength(3))

    fireEvent.click(screen.getByTestId('desk-card-pick-ws-sol'))
    fireEvent.click(screen.getByTestId('desk-card-pick-ws-eth'))
    expect(screen.getByTestId('home-selection').textContent).toContain('2 selected')

    fireEvent.click(screen.getByTestId('home-selection-delete'))
    expect(api.workspaces.delete).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('home-selection-delete-confirm'))

    await waitFor(() => expect(wallNames()).toEqual(['BTC Perpetual Desk']))
    expect(api.workspaces.delete).toHaveBeenCalledTimes(2)
    // The bar goes with the selection it was describing.
    expect(screen.queryByTestId('home-selection')).toBeNull()
  })

  it('picks with a plain click on the card once the wall is selecting', async () => {
    stubWall()
    render(<App />)
    await waitFor(() => expect(wallNames()).toHaveLength(3))

    fireEvent.click(screen.getByTestId('desk-card-pick-ws-sol'))
    // The card itself, not its checkbox — and it adds to the set rather than
    // throwing it away and opening the desk.
    fireEvent.click(screen.getByTestId('desk-card-ws-eth'))

    expect(screen.getByTestId('home-selection').textContent).toContain('2 selected')
    expect(screen.getByTestId('home-view')).toBeTruthy()
  })

  it('opens again once the last pick is cleared', async () => {
    stubWall()
    render(<App />)
    await waitFor(() => expect(wallNames()).toHaveLength(3))

    fireEvent.click(screen.getByTestId('desk-card-pick-ws-sol'))
    // Clicking the only picked card again empties the set, and the wall goes
    // back to opening what you click.
    fireEvent.click(screen.getByTestId('desk-card-ws-sol'))
    expect(screen.queryByTestId('home-selection')).toBeNull()

    fireEvent.click(screen.getByTestId('desk-card-ws-sol'))
    await waitFor(() => expect(screen.queryByTestId('home-view')).toBeNull())
  })

  it('takes a range with shift, in the order the wall is drawn', async () => {
    stubWall()
    render(<App />)
    await waitFor(() => expect(wallNames()).toHaveLength(3))

    fireEvent.click(screen.getByTestId('desk-card-pick-ws-sol'))
    fireEvent.click(screen.getByTestId('desk-card-pick-ws-eth'), { shiftKey: true })

    // sol → eth spans the whole wall as it is currently ordered.
    expect(screen.getByTestId('home-selection').textContent).toContain('3 selected')
  })

  it('drops a selection when the desks in it are gone', async () => {
    stubWall()
    render(<App />)
    await waitFor(() => expect(wallNames()).toHaveLength(3))

    fireEvent.click(screen.getByTestId('desk-card-pick-ws-sol'))
    fireEvent.click(screen.getByTestId('home-selection-delete'))
    fireEvent.click(screen.getByTestId('home-selection-delete-confirm'))

    await waitFor(() => expect(screen.queryByTestId('home-selection')).toBeNull())
  })

  it('renames a desk in place, keeping its id and its body', async () => {
    const { api, bodies } = stubWall()
    render(<App />)
    await waitFor(() => expect(wallNames()).toHaveLength(3))

    fireEvent.click(screen.getByTestId('desk-card-menu-ws-btc'))
    fireEvent.click(await screen.findByText('Rename'))

    const field = screen.getByTestId('desk-card-rename-ws-btc')
    fireEvent.change(field, { target: { value: 'Squeeze Watch' } })
    fireEvent.keyDown(field, { key: 'Enter' })

    await waitFor(() => expect(wallNames()).toContain('Squeeze Watch'))
    const write = api.saves.at(-1)!
    expect(write.id).toBe('ws-btc')
    // The body is rewritten too — a file whose name disagrees with its row
    // reads as two desks the moment it is opened.
    expect(JSON.stringify(write.workspace)).toContain('Squeeze Watch')
    expect(countWindows(write.workspace)).toBe(bodies.get('ws-btc')!.windows.length)
    // One desk, still.
    expect(wallNames()).toHaveLength(3)
  })

  it('forgets a rename on escape', async () => {
    const { api } = stubWall()
    render(<App />)
    await waitFor(() => expect(wallNames()).toHaveLength(3))

    fireEvent.click(screen.getByTestId('desk-card-menu-ws-btc'))
    fireEvent.click(await screen.findByText('Rename'))

    const field = screen.getByTestId('desk-card-rename-ws-btc')
    fireEvent.change(field, { target: { value: 'nope' } })
    fireEvent.keyDown(field, { key: 'Escape' })

    expect(api.workspaces.save).not.toHaveBeenCalled()
    expect(wallNames()).toContain('BTC Perpetual Desk')
  })

  it('still offers a card for a desk whose body it cannot read', async () => {
    stubBridge({
      list: [{ id: 'ws-bad', name: 'Corrupt', updatedAt: new Date().toISOString() }],
      // Readable envelope, unreadable body — the case a schema change makes.
      load: () => ({ schemaVersion: 1, id: 'ws-bad', name: 'Corrupt', workspace: { nope: true } }),
    })
    render(<App />)

    const card = await screen.findByTestId('desk-card-ws-bad')
    expect(card.textContent).toContain('Corrupt')
    expect(card.querySelectorAll('.thumb-win')).toHaveLength(0)
  })
})
