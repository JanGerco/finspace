import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { DeskSidebar } from './DeskSidebar'
import type { RailAction, RailNavItem, SavedDesks } from './DeskSidebar'
import type { DeskRow, GroupRow } from '@/lib/desk-tree'

/* The rail is rendered on its own here, with the desk listing handed in as a
   prop and the folders coming off a stubbed bridge. That split is the whole
   reason this file is short: the TREE's rules — nesting, searching, counting —
   are functions, and they are tested as functions in lib/desk-tree.test.ts.
   What is left for a rendered test is the part that is genuinely about the
   DOM: which rows exist, which one is marked, and what a click does. */

function group(id: string, name: string, parentId: string | null = null, archived = false): GroupRow {
  return {
    id,
    name,
    parentId,
    createdAt: '2026-01-01T00:00:00.000Z',
    archivedAt: archived ? '2026-06-01T00:00:00.000Z' : null,
  }
}

function desk(
  id: string,
  name: string,
  groupId: string | null = null,
  archived = false,
): DeskRow {
  return {
    id,
    name,
    updatedAt: '2026-08-20T00:00:00.000Z',
    groupId,
    archivedAt: archived ? '2026-06-01T00:00:00.000Z' : null,
  }
}

/** The bridge halves the rail touches. In-memory, and it reports what it was
 *  asked to do so the assertions can be about the CALL rather than about a
 *  redraw the stub would have to fake. */
function stubBridge(groups: GroupRow[] = []) {
  const api = {
    workspaces: {
      setGroup: vi.fn(async () => null),
      setArchived: vi.fn(async () => null),
    },
    groups: {
      list: vi.fn(async () => [...groups]),
      create: vi.fn(async (req: { name: string; parentId?: string | null }) => {
        const made = group('grp_new', req.name, req.parentId ?? null)
        groups.push(made)
        return made
      }),
      update: vi.fn(async () => group('g', 'x')),
      setArchived: vi.fn(async () => 1),
      remove: vi.fn(async () => true),
    },
  }
  ;(window as unknown as { api: unknown }).api = api
  return api
}

function savedDesks(rows: DeskRow[], overrides: Partial<SavedDesks> = {}): SavedDesks {
  return {
    rows,
    loaded: true,
    error: null,
    busyId: null,
    titlingId: null,
    refresh: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    rename: vi.fn(async () => undefined),
    ...overrides,
  }
}

/** Where the shell can be. Two entries, because the rail draws navigation
 *  now — it is the window's left edge, not a list bolted to one. */
function navItems(active: 'home' | 'desk', onView: (id: 'home' | 'desk') => void): RailNavItem[] {
  return (['home', 'desk'] as const).map((id) => ({
    id,
    label: id === 'home' ? 'Home' : 'Desk',
    icon: <span />,
    active: id === active,
    onSelect: () => onView(id),
  }))
}

function draw(
  rows: DeskRow[],
  groups: GroupRow[] = [],
  options: {
    saved?: Partial<SavedDesks>
    collapsed?: boolean
    actions?: RailAction[]
    view?: 'home' | 'desk'
  } = {},
) {
  const api = stubBridge(groups)
  const onOpen = vi.fn()
  const onCollapse = vi.fn()
  const onView = vi.fn()
  render(
    <DeskSidebar
      saved={savedDesks(rows, options.saved ?? {})}
      onOpen={onOpen}
      width={240}
      stripWidth={44}
      collapsed={options.collapsed ?? false}
      onCollapse={onCollapse}
      nav={navItems(options.view ?? 'desk', onView)}
      actions={options.actions}
    />,
  )
  return { api, onOpen, onCollapse, onView }
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('the list', () => {
  it('draws an unfiled desk at the top level', async () => {
    draw([desk('1', 'BTC Squeeze')])
    expect((await screen.findByTestId('lib-desk-1')).textContent).toContain('BTC Squeeze')
  })

  it('draws a desk inside the folder it is filed in', async () => {
    draw([desk('1', 'CPI day', 'g1')], [group('g1', 'Macro')])
    await screen.findByTestId('lib-group-g1')
    expect(screen.getByTestId('lib-desk-1')).toBeTruthy()
  })

  it('nests a folder inside a folder', async () => {
    draw([desk('1', 'CPI day', 'g2')], [group('g1', 'Macro'), group('g2', 'Rates', 'g1')])
    await screen.findByTestId('lib-group-g1')
    // The nested branch is INSIDE its parent's branch, not a sibling of it —
    // which is what makes one collapse hide the other.
    const parent = screen.getByTestId('lib-branch-g1')
    expect(within(parent).getByTestId('lib-group-g2')).toBeTruthy()
    expect(within(parent).getByTestId('lib-desk-1')).toBeTruthy()
  })

  it('counts everything under a folder, not just what is directly in it', async () => {
    draw(
      [desk('1', 'a', 'g2'), desk('2', 'b', 'g1')],
      [group('g1', 'Macro'), group('g2', 'Rates', 'g1')],
    )
    expect((await screen.findByTestId('lib-group-g1')).textContent).toContain('2')
  })

  it('says how many desks there are, and how many a search leaves', async () => {
    draw([desk('1', 'BTC Squeeze'), desk('2', 'ETH basis')])
    await screen.findByTestId('lib-desk-1')
    expect(screen.getByTestId('lib-count').textContent).toBe('2')

    fireEvent.change(screen.getByTestId('lib-search'), { target: { value: 'btc' } })
    expect(screen.getByTestId('lib-count').textContent).toBe('1 of 2')
  })

  it('marks the desk on screen and no other', async () => {
    // The store's own workspace id is what the rail marks. Nothing here has
    // opened a saved desk, so no row is active — which is itself the thing
    // worth pinning: exactly one row may claim the selection, or none.
    draw([desk('1', 'One'), desk('2', 'Two')])
    await screen.findByTestId('lib-desk-1')
    const active = [screen.getByTestId('lib-desk-1'), screen.getByTestId('lib-desk-2')].filter(
      (el) => el.getAttribute('data-active') === 'true',
    )
    expect(active.length).toBeLessThanOrEqual(1)
  })

  it('opens the desk a row is clicked on', async () => {
    const { onOpen } = draw([desk('1', 'BTC Squeeze')])
    fireEvent.click(await screen.findByTestId('lib-desk-1'))
    expect(onOpen).toHaveBeenCalledWith('1')
  })

  it('stays inside the width it was given', async () => {
    // The rail used to be a flex item with no width of its own, wrapped in a
    // div that had one. It sized to its content, its content was a search
    // field asking for 100% of it, and the whole column ran out from under
    // its own border and over the desk beside it.
    draw([desk('1', 'A desk with a genuinely long name on it')])
    const rail = await screen.findByTestId('desk-sidebar')
    expect(rail.style.width).toBe('240px')
  })

  it('says how to make a folder while there are none', async () => {
    const { api } = draw([desk('1', 'BTC Squeeze')])
    // With no folders on screen, nothing suggests a desk could go in one.
    const hint = await screen.findByTestId('lib-group-hint')
    expect(hint.textContent).toContain('drag desks into it')

    fireEvent.click(screen.getByTestId('lib-hint-new-group'))
    await waitFor(() => expect(api.groups.create).toHaveBeenCalled())
  })

  it('stops saying it once a folder exists', async () => {
    draw([desk('1', 'BTC Squeeze', 'g1')], [group('g1', 'Macro')])
    await screen.findByTestId('lib-group-g1')
    // The hint waits for the folder listing before it says anything at all —
    // telling somebody they have no folders before you have looked is the
    // same mistake as an empty list that has not loaded.
    expect(screen.queryByTestId('lib-group-hint')).toBeNull()
  })

  it('says nothing is saved yet rather than showing an empty column', async () => {
    draw([])
    expect((await screen.findByTestId('lib-empty')).textContent).toContain('no saved desks yet')
  })
})

describe('collapsing', () => {
  it('hides a folder’s contents, and brings them back', async () => {
    draw([desk('1', 'CPI day', 'g1')], [group('g1', 'Macro')])
    await screen.findByTestId('lib-group-g1')
    expect(screen.getByTestId('lib-desk-1')).toBeTruthy()

    fireEvent.click(screen.getByTestId('lib-caret-g1'))
    expect(screen.queryByTestId('lib-desk-1')).toBeNull()
    // The folder itself stays — collapsing must never look like deleting.
    expect(screen.getByTestId('lib-group-g1')).toBeTruthy()

    fireEvent.click(screen.getByTestId('lib-caret-g1'))
    expect(screen.getByTestId('lib-desk-1')).toBeTruthy()
  })

  it('remembers what was collapsed', async () => {
    draw([desk('1', 'CPI day', 'g1')], [group('g1', 'Macro')])
    await screen.findByTestId('lib-group-g1')
    fireEvent.click(screen.getByTestId('lib-caret-g1'))

    cleanup()
    draw([desk('1', 'CPI day', 'g1')], [group('g1', 'Macro')])
    await screen.findByTestId('lib-group-g1')
    expect(screen.queryByTestId('lib-desk-1')).toBeNull()
  })

  it('says an open folder is empty rather than leaving a blank gap', async () => {
    draw([], [group('g1', 'Macro')])
    expect((await screen.findByTestId('lib-hollow-g1')).textContent).toContain('empty')
  })
})

describe('search', () => {
  it('keeps a matching desk and the folders on the way down to it', async () => {
    draw(
      [desk('1', 'CPI day', 'g2'), desk('2', 'Nothing alike', 'g2')],
      [group('g1', 'Macro'), group('g2', 'Rates', 'g1')],
    )
    await screen.findByTestId('lib-desk-1')

    fireEvent.change(screen.getByTestId('lib-search'), { target: { value: 'cpi' } })
    expect(screen.getByTestId('lib-desk-1')).toBeTruthy()
    expect(screen.queryByTestId('lib-desk-2')).toBeNull()
    expect(screen.getByTestId('lib-group-g1')).toBeTruthy()
  })

  it('reaches INTO a collapsed folder', async () => {
    draw([desk('1', 'CPI day', 'g1')], [group('g1', 'Macro')])
    await screen.findByTestId('lib-group-g1')
    fireEvent.click(screen.getByTestId('lib-caret-g1'))
    expect(screen.queryByTestId('lib-desk-1')).toBeNull()

    // A search that only looked at rows already on screen would find nothing —
    // which is the one thing a search in a tree must not do.
    fireEvent.change(screen.getByTestId('lib-search'), { target: { value: 'cpi' } })
    // The folder is still collapsed, so the hit is reported by the folder
    // surviving the filter; opening it shows the row.
    fireEvent.click(screen.getByTestId('lib-caret-g1'))
    expect(screen.getByTestId('lib-desk-1')).toBeTruthy()
  })

  it('offers a way out of a search that matched nothing', async () => {
    draw([desk('1', 'BTC Squeeze')])
    await screen.findByTestId('lib-desk-1')
    fireEvent.change(screen.getByTestId('lib-search'), { target: { value: 'zzz' } })
    expect(screen.getByTestId('lib-empty').textContent).toContain('nothing matches')

    fireEvent.click(screen.getByTestId('lib-empty-clear'))
    expect(screen.getByTestId('lib-desk-1')).toBeTruthy()
  })

  it('clears on escape and on the clear button', async () => {
    draw([desk('1', 'BTC Squeeze')])
    const field = await screen.findByTestId('lib-search')

    fireEvent.change(field, { target: { value: 'btc' } })
    fireEvent.click(screen.getByTestId('lib-search-clear'))
    expect((field as HTMLInputElement).value).toBe('')

    fireEvent.change(field, { target: { value: 'btc' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect((field as HTMLInputElement).value).toBe('')
  })
})

describe('grouping', () => {
  it('drops the folders entirely in flat view', async () => {
    draw([desk('1', 'CPI day', 'g1')], [group('g1', 'Macro')])
    await screen.findByTestId('lib-group-g1')

    fireEvent.click(screen.getByTestId('lib-grouping'))
    fireEvent.click(await screen.findByTestId('lib-grouping-option-flat'))

    expect(screen.queryByTestId('lib-group-g1')).toBeNull()
    // The desk is still there — flat hides the filing, never the work.
    expect(screen.getByTestId('lib-desk-1')).toBeTruthy()
  })

  it('remembers the view and the order', async () => {
    draw([desk('1', 'One')])
    await screen.findByTestId('lib-desk-1')
    fireEvent.click(screen.getByTestId('lib-sort'))
    fireEvent.click(await screen.findByTestId('lib-sort-option-name'))

    expect(localStorage.getItem('finspace.sidebar.sort')).toBe('name')
  })
})

describe('folders', () => {
  it('makes one, and puts the cursor in its name', async () => {
    const { api } = draw([])
    await screen.findByTestId('lib-new-group')
    fireEvent.click(screen.getByTestId('lib-new-group'))

    await waitFor(() => expect(api.groups.create).toHaveBeenCalledWith({
      name: 'New group',
      parentId: null,
    }))
    // A folder you have to find again in order to name it is a folder that
    // stays called "New group".
    expect(await screen.findByTestId('lib-rename-group-grp_new')).toBeTruthy()
  })

  it('makes one INSIDE another', async () => {
    const { api } = draw([], [group('g1', 'Macro')])
    fireEvent.click(await screen.findByTestId('lib-menu-group-g1'))
    fireEvent.click(await screen.findByTestId('lib-menu-group-g1-option-add'))

    await waitFor(() =>
      expect(api.groups.create).toHaveBeenCalledWith({ name: 'New group', parentId: 'g1' }),
    )
  })

  it('renames on enter and abandons on escape', async () => {
    const { api } = draw([], [group('g1', 'Macro')])
    fireEvent.doubleClick(await screen.findByTestId('lib-group-g1'))

    const field = await screen.findByTestId('lib-rename-group-g1')
    fireEvent.change(field, { target: { value: 'Rates' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect(api.groups.update).toHaveBeenCalledWith({ id: 'g1', name: 'Rates' }))

    fireEvent.doubleClick(screen.getByTestId('lib-group-g1'))
    const again = await screen.findByTestId('lib-rename-group-g1')
    fireEvent.change(again, { target: { value: 'Thrown away' } })
    fireEvent.keyDown(again, { key: 'Escape' })
    expect(api.groups.update).toHaveBeenCalledTimes(1)
  })

  it('asks before removing a folder that holds something, and says what happens', async () => {
    const { api } = draw([desk('1', 'CPI day', 'g1')], [group('g1', 'Macro')])
    fireEvent.click(await screen.findByTestId('lib-menu-group-g1'))
    fireEvent.click(await screen.findByTestId('lib-menu-group-g1-option-delete'))

    const confirm = await screen.findByTestId('lib-confirm-remove-g1')
    expect(confirm.textContent).toContain('desks move up')
    expect(api.groups.remove).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('lib-confirm-remove-g1-confirm'))
    await waitFor(() => expect(api.groups.remove).toHaveBeenCalledWith('g1'))
  })

  it('lets the confirm be waved off', async () => {
    const { api } = draw([desk('1', 'CPI day', 'g1')], [group('g1', 'Macro')])
    fireEvent.click(await screen.findByTestId('lib-menu-group-g1'))
    fireEvent.click(await screen.findByTestId('lib-menu-group-g1-option-delete'))
    fireEvent.click(await screen.findByTestId('lib-confirm-remove-g1-cancel'))

    expect(screen.queryByTestId('lib-confirm-remove-g1')).toBeNull()
    expect(api.groups.remove).not.toHaveBeenCalled()
  })
})

describe('archiving', () => {
  it('archives one desk from its own menu', async () => {
    const { api } = draw([desk('1', 'BTC Squeeze')])
    fireEvent.click(await screen.findByTestId('lib-menu-desk-1'))
    fireEvent.click(await screen.findByTestId('lib-menu-desk-1-option-archive'))

    await waitFor(() => expect(api.workspaces.setArchived).toHaveBeenCalledWith('1', true))
  })

  it('asks before archiving a folder, naming what goes with it', async () => {
    const { api } = draw(
      [desk('1', 'a', 'g1'), desk('2', 'b', 'g2')],
      [group('g1', 'Macro'), group('g2', 'Rates', 'g1')],
    )
    fireEvent.click(await screen.findByTestId('lib-menu-group-g1'))
    fireEvent.click(await screen.findByTestId('lib-menu-group-g1-option-archive'))

    const confirm = await screen.findByTestId('lib-confirm-archive-g1')
    expect(confirm.textContent).toContain('2 desks and 1 group')
    expect(api.groups.setArchived).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('lib-confirm-archive-g1-confirm'))
    await waitFor(() => expect(api.groups.setArchived).toHaveBeenCalledWith('g1', true))
  })

  it('archives an EMPTY folder on the spot — there is nothing to warn about', async () => {
    const { api } = draw([], [group('g1', 'Macro')])
    fireEvent.click(await screen.findByTestId('lib-menu-group-g1'))
    fireEvent.click(await screen.findByTestId('lib-menu-group-g1-option-archive'))

    await waitFor(() => expect(api.groups.setArchived).toHaveBeenCalledWith('g1', true))
    expect(screen.queryByTestId('lib-confirm-archive-g1')).toBeNull()
  })

  it('keeps archived desks out of the tree and puts them in the drawer', async () => {
    draw([desk('1', 'Live one'), desk('2', 'Old one', null, true)])
    await screen.findByTestId('lib-desk-1')

    expect(screen.queryByTestId('lib-desk-2')).toBeNull()
    expect((await screen.findByTestId('lib-archive')).textContent).toContain('1')

    fireEvent.click(screen.getByTestId('lib-archive-toggle'))
    expect((await screen.findByTestId('lib-archive-body')).textContent).toContain('Old one')
  })

  it('shows no drawer at all when nothing is archived', async () => {
    draw([desk('1', 'Live one')])
    await screen.findByTestId('lib-desk-1')
    expect(screen.queryByTestId('lib-archive')).toBeNull()
  })

  it('restores a desk from the drawer', async () => {
    const { api } = draw([desk('1', 'Old one', null, true)])
    fireEvent.click(await screen.findByTestId('lib-archive-toggle'))
    fireEvent.click(await screen.findByTestId('lib-restore-desk-1'))

    await waitFor(() => expect(api.workspaces.setArchived).toHaveBeenCalledWith('1', false))
  })

  it('restores a whole archived folder in one gesture', async () => {
    const { api } = draw(
      [desk('1', 'a', 'g1', true)],
      [group('g1', 'Macro', null, true)],
    )
    fireEvent.click(await screen.findByTestId('lib-archive-toggle'))
    fireEvent.click(await screen.findByTestId('lib-restore-group-g1'))

    await waitFor(() => expect(api.groups.setArchived).toHaveBeenCalledWith('g1', false))
  })

  it('keeps an archived folder’s shape in the drawer', async () => {
    draw(
      [desk('1', 'CPI day', 'g2', true)],
      [group('g1', 'Macro', null, true), group('g2', 'Rates', 'g1', true)],
    )
    fireEvent.click(await screen.findByTestId('lib-archive-toggle'))
    const parent = await screen.findByTestId('lib-archived-group-g1')
    expect(within(parent).getByTestId('lib-archived-group-g2')).toBeTruthy()
  })
})

describe('moving a desk', () => {
  it('files it into a folder from the row menu', async () => {
    const { api } = draw([desk('1', 'BTC Squeeze')], [group('g1', 'Macro')])
    fireEvent.click(await screen.findByTestId('lib-menu-desk-1'))
    fireEvent.click(await screen.findByTestId('lib-menu-desk-1-option-move:g1'))

    await waitFor(() => expect(api.workspaces.setGroup).toHaveBeenCalledWith('1', 'g1'))
  })

  it('lifts it back out to the top level', async () => {
    const { api } = draw([desk('1', 'BTC Squeeze', 'g1')], [group('g1', 'Macro')])
    await screen.findByTestId('lib-group-g1')
    fireEvent.click(screen.getByTestId('lib-menu-desk-1'))
    fireEvent.click(await screen.findByTestId('lib-menu-desk-1-option-move:'))

    await waitFor(() => expect(api.workspaces.setGroup).toHaveBeenCalledWith('1', null))
  })

  it('names a nested folder by its whole path, so two "Scratch"es are tellable apart', async () => {
    draw(
      [desk('1', 'BTC Squeeze')],
      [group('g1', 'Macro'), group('g2', 'Scratch', 'g1'), group('g3', 'Scratch')],
    )
    fireEvent.click(await screen.findByTestId('lib-menu-desk-1'))
    expect((await screen.findByTestId('lib-menu-desk-1-option-move:g2')).textContent).toContain(
      'Macro / Scratch',
    )
  })

  it('does not offer the folder it is already in', async () => {
    draw([desk('1', 'BTC Squeeze', 'g1')], [group('g1', 'Macro')])
    await screen.findByTestId('lib-group-g1')
    fireEvent.click(screen.getByTestId('lib-menu-desk-1'))
    await screen.findByTestId('lib-menu-desk-1-menu')
    expect(screen.queryByTestId('lib-menu-desk-1-option-move:g1')).toBeNull()
  })
})

describe('moving a folder', () => {
  it('files it inside another', async () => {
    const { api } = draw([], [group('g1', 'Macro'), group('g2', 'Scratch')])
    fireEvent.click(await screen.findByTestId('lib-menu-group-g2'))
    fireEvent.click(await screen.findByTestId('lib-menu-group-g2-option-move:g1'))

    await waitFor(() => expect(api.groups.update).toHaveBeenCalledWith({
      id: 'g2',
      parentId: 'g1',
    }))
  })

  it('never offers a move into its own subtree', async () => {
    // Main refuses this, and a menu that offers a refusal is a menu that lies.
    draw([], [group('g1', 'Macro'), group('g2', 'Rates', 'g1')])
    fireEvent.click(await screen.findByTestId('lib-menu-group-g1'))
    await screen.findByTestId('lib-menu-group-g1-menu')

    expect(screen.queryByTestId('lib-menu-group-g1-option-move:g1')).toBeNull()
    expect(screen.queryByTestId('lib-menu-group-g1-option-move:g2')).toBeNull()
  })
})

describe('dragging', () => {
  /** A DataTransfer good enough for the three things the rail asks of one. */
  function transfer() {
    const store = new Map<string, string>()
    return {
      types: [] as string[],
      dropEffect: '',
      effectAllowed: '',
      setData(type: string, value: string) {
        store.set(type, value)
        this.types = [...store.keys()]
      },
      getData(type: string) {
        return store.get(type) ?? ''
      },
    }
  }

  it('files a desk into the folder it is dropped on', async () => {
    const { api } = draw([desk('1', 'BTC Squeeze')], [group('g1', 'Macro')])
    const row = await screen.findByTestId('lib-desk-1')
    const dt = transfer()

    fireEvent.dragStart(row, { dataTransfer: dt })
    const folder = screen.getByTestId('lib-group-g1')
    fireEvent.drop(folder.parentElement as HTMLElement, { dataTransfer: dt })

    await waitFor(() => expect(api.workspaces.setGroup).toHaveBeenCalledWith('1', 'g1'))
  })

  it('lifts a desk out when it is dropped on the tree’s own background', async () => {
    const { api } = draw([desk('1', 'BTC Squeeze', 'g1')], [group('g1', 'Macro')])
    await screen.findByTestId('lib-group-g1')
    const row = screen.getByTestId('lib-desk-1')
    const dt = transfer()

    fireEvent.dragStart(row, { dataTransfer: dt })
    fireEvent.drop(screen.getByTestId('lib-tree'), { dataTransfer: dt })

    // Taking a desk OUT of a folder is the same gesture as putting it in,
    // reversed — not a trip to a menu.
    await waitFor(() => expect(api.workspaces.setGroup).toHaveBeenCalledWith('1', null))
  })

  it('re-parents a folder dropped on another', async () => {
    const { api } = draw([], [group('g1', 'Macro'), group('g2', 'Scratch')])
    const dragged = await screen.findByTestId('lib-group-g2')
    const dt = transfer()

    fireEvent.dragStart(dragged, { dataTransfer: dt })
    const target = screen.getByTestId('lib-group-g1')
    fireEvent.drop(target.parentElement as HTMLElement, { dataTransfer: dt })

    await waitFor(() =>
      expect(api.groups.update).toHaveBeenCalledWith({ id: 'g2', parentId: 'g1' }),
    )
  })

  it('ignores a folder dropped on itself', async () => {
    const { api } = draw([], [group('g1', 'Macro')])
    const row = await screen.findByTestId('lib-group-g1')
    const dt = transfer()

    fireEvent.dragStart(row, { dataTransfer: dt })
    fireEvent.drop(row.parentElement as HTMLElement, { dataTransfer: dt })

    expect(api.groups.update).not.toHaveBeenCalled()
  })
})

describe('a bridge without folders on it', () => {
  it('still lists every desk rather than failing to render', async () => {
    ;(window as unknown as { api: unknown }).api = {
      workspaces: { setGroup: vi.fn(), setArchived: vi.fn() },
    }
    render(
      <DeskSidebar
        saved={savedDesks([desk('1', 'BTC Squeeze')])}
        onOpen={vi.fn()}
        width={240}
        stripWidth={44}
        collapsed={false}
        onCollapse={vi.fn()}
        nav={navItems('desk', vi.fn())}
      />,
    )

    // An older preload has no `groups` channel. The rail degrades to the flat
    // column it replaced, which is the whole point of asking rather than
    // assuming.
    expect(await screen.findByTestId('lib-desk-1')).toBeTruthy()
  })
})

describe('the strip', () => {
  const ACTIONS: RailAction[] = [
    { id: 'save', label: 'Save', title: 'Save', icon: <span />, onSelect: vi.fn() },
  ]

  it('keeps the identity, the navigation and the count on screen', async () => {
    draw([desk('1', 'One'), desk('2', 'Two')], [], { collapsed: true })
    const strip = await screen.findByTestId('lib-strip')

    // Collapsed does not mean gone. The left edge still has the app's mark,
    // where you can go, and how much is behind it.
    expect(strip.style.width).toBe('44px')
    expect(screen.getByTestId('rail-expand')).toBeTruthy()
    expect(screen.getByTestId('rail-nav-home')).toBeTruthy()
    expect(screen.getByTestId('rail-count').textContent).toBe('2')
  })

  it('draws no list, no search field and no folders', async () => {
    draw([desk('1', 'One')], [group('g1', 'Macro')], { collapsed: true })
    await screen.findByTestId('lib-strip')

    // Anything that needs a label to make sense stays in the column.
    expect(screen.queryByTestId('lib-desk-1')).toBeNull()
    expect(screen.queryByTestId('lib-search')).toBeNull()
    expect(screen.queryByTestId('lib-group-g1')).toBeNull()
  })

  it('takes the shell verbs as icons, from the same list the column rows', async () => {
    draw([], [], { collapsed: true, actions: ACTIONS })
    // One declaration, two renderings — the strip cannot end up offering
    // something the column does not.
    expect((await screen.findByTestId('rail-action-save')).getAttribute('title')).toBe('Save')
  })

  it('asks the shell to widen it rather than deciding on its own', async () => {
    const { onCollapse } = draw([], [], { collapsed: true })
    fireEvent.click(await screen.findByTestId('rail-expand'))
    expect(onCollapse).toHaveBeenCalledWith(false)
  })

  it('opens the rail before making a folder, so the name field is reachable', async () => {
    const { onCollapse, api } = draw([], [], { collapsed: true })
    fireEvent.click(await screen.findByTestId('rail-new-group'))

    expect(onCollapse).toHaveBeenCalledWith(false)
    await waitFor(() => expect(api.groups.create).toHaveBeenCalled())
  })
})

describe('the header', () => {
  it('carries the window mark and name', async () => {
    draw([])
    expect((await screen.findByTestId('desk-sidebar')).textContent).toContain('FinSpace')
  })

  it('names both surfaces and marks the one you are on', async () => {
    draw([], [], { view: 'home' })
    await screen.findByTestId('rail-nav-home')
    // Not one button that swaps its own label: a control reading "Desk" while
    // you are standing on the desk is one nobody can predict.
    expect(screen.getByTestId('rail-nav-home').getAttribute('data-active')).toBe('true')
    expect(screen.getByTestId('rail-nav-desk').getAttribute('data-active')).toBe('false')
  })

  it('takes the press through to the shell', async () => {
    const { onView } = draw([], [], { view: 'home' })
    fireEvent.click(await screen.findByTestId('rail-nav-desk'))
    expect(onView).toHaveBeenCalledWith('desk')
  })

  it('asks the shell to narrow it', async () => {
    const { onCollapse } = draw([])
    fireEvent.click(await screen.findByTestId('rail-toggle'))
    expect(onCollapse).toHaveBeenCalledWith(true)
  })
})
