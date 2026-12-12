import { describe, expect, it } from 'vitest'
import {
  ancestorGroupIds,
  buildDeskTree,
  deskCountUnder,
  groupPaths,
  matchesQuery,
  sortDesks,
  subtreeGroupIds,
} from './desk-tree'
import type { DeskRow, GroupRow, TreeGroup } from './desk-tree'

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
  updatedAt = '2026-01-01T00:00:00.000Z',
  archived = false,
): DeskRow {
  return { id, name, updatedAt, groupId, archivedAt: archived ? '2026-06-01T00:00:00.000Z' : null }
}

/** The ids of a node's folders, top-down — what most assertions here are
 *  actually about, without the noise of the whole node. */
const ids = (nodes: readonly TreeGroup[]): string[] => nodes.map((node) => node.group.id)
const deskIds = (rows: readonly DeskRow[]): string[] => rows.map((row) => row.id)

describe('matchesQuery', () => {
  it('matches case-insensitively', () => {
    expect(matchesQuery('BTC Funding Watch', 'btc')).toBe(true)
  })

  it('requires every word, in any order', () => {
    expect(matchesQuery('Funding vs BTC basis', 'btc funding')).toBe(true)
    expect(matchesQuery('Funding vs BTC basis', 'btc perps')).toBe(false)
  })

  it('matches everything on an empty or blank query', () => {
    expect(matchesQuery('anything', '')).toBe(true)
    expect(matchesQuery('anything', '   ')).toBe(true)
  })
})

describe('buildDeskTree — nesting', () => {
  const groups = [group('a', 'Macro'), group('b', 'Rates', 'a'), group('c', 'Scratch')]
  const desks = [desk('1', 'CPI day', 'b'), desk('2', 'Loose desk'), desk('3', 'Odds', 'a')]

  it('nests a group under its parent', () => {
    const tree = buildDeskTree(groups, desks)
    expect(ids(tree.groups)).toEqual(['a', 'c'])
    const macro = tree.groups[0]
    expect(ids(macro.groups)).toEqual(['b'])
    expect(macro.depth).toBe(0)
    expect(macro.groups[0].depth).toBe(1)
  })

  it('counts desks in a group AND everything beneath it', () => {
    const tree = buildDeskTree(groups, desks)
    // Macro holds one directly and one through Rates.
    expect(tree.groups[0].total).toBe(2)
    expect(tree.groups[0].desks.map((d) => d.id)).toEqual(['3'])
  })

  it('puts an unfiled desk at the top level', () => {
    expect(deskIds(buildDeskTree(groups, desks).desks)).toEqual(['2'])
  })

  it('counts every desk in the tree', () => {
    expect(buildDeskTree(groups, desks).total).toBe(3)
  })
})

describe('buildDeskTree — broken links are visible, never hidden', () => {
  it('promotes a group whose parent is gone to the top level', () => {
    const tree = buildDeskTree([group('b', 'Rates', 'missing')], [])
    expect(ids(tree.groups)).toEqual(['b'])
  })

  it('promotes a desk whose group is gone to the top level', () => {
    const tree = buildDeskTree([], [desk('1', 'Orphan', 'missing')])
    expect(deskIds(tree.desks)).toEqual(['1'])
  })

  it('survives a cycle rather than descending forever', () => {
    const cyclic = [group('a', 'A', 'b'), group('b', 'B', 'a')]
    // Neither has a reachable root, so the tree is empty — but it terminates,
    // which is the whole point. A hand-edited file must not hang the window.
    expect(() => buildDeskTree(cyclic, [])).not.toThrow()
    expect(buildDeskTree(cyclic, []).total).toBe(0)
  })
})

describe('buildDeskTree — the archived half', () => {
  const groups = [group('a', 'Macro'), group('b', 'Rates', 'a', true)]
  const desks = [
    desk('1', 'Live one', 'a'),
    desk('2', 'Archived one', 'b', '2026-01-01T00:00:00.000Z', true),
    desk('3', 'Archived loose', null, '2026-01-01T00:00:00.000Z', true),
  ]

  it('leaves archived rows out of the live tree', () => {
    const tree = buildDeskTree(groups, desks)
    expect(ids(tree.groups)).toEqual(['a'])
    expect(tree.groups[0].groups).toEqual([])
    expect(tree.total).toBe(1)
  })

  it('builds the archive from the same nesting rules', () => {
    const tree = buildDeskTree(groups, desks, { archived: true })
    // Rates is archived and its parent is not, so it is a ROOT of the archive
    // rather than missing from it.
    expect(ids(tree.groups)).toEqual(['b'])
    expect(deskIds(tree.groups[0].desks)).toEqual(['2'])
    expect(deskIds(tree.desks)).toEqual(['3'])
  })
})

describe('buildDeskTree — search', () => {
  const groups = [group('a', 'Macro'), group('b', 'Rates', 'a'), group('c', 'Scratch')]
  const desks = [
    desk('1', 'CPI day', 'b'),
    desk('2', 'BTC funding', 'c'),
    desk('3', 'Loose BTC'),
    desk('4', 'Nothing to do with it', 'b'),
  ]

  it('keeps a matching desk and every folder on the way down to it', () => {
    const tree = buildDeskTree(groups, desks, { query: 'cpi' })
    expect(ids(tree.groups)).toEqual(['a'])
    expect(ids(tree.groups[0].groups)).toEqual(['b'])
    expect(deskIds(tree.groups[0].groups[0].desks)).toEqual(['1'])
    expect(tree.desks).toEqual([])
  })

  it('drops a folder with nothing matching under it', () => {
    expect(ids(buildDeskTree(groups, desks, { query: 'cpi' }).groups)).not.toContain('c')
  })

  it('keeps a matching folder whole, contents unfiltered', () => {
    const tree = buildDeskTree(groups, desks, { query: 'rates' })
    // Rates matched by name, so both its desks come — including the one whose
    // own name has nothing to do with the query.
    expect(deskIds(tree.groups[0].groups[0].desks).sort()).toEqual(['1', '4'])
  })

  it('searches unfiled desks too', () => {
    const tree = buildDeskTree(groups, desks, { query: 'btc' })
    expect(deskIds(tree.desks)).toEqual(['3'])
    expect(ids(tree.groups)).toEqual(['c'])
  })

  it('recounts the totals against what survived the search', () => {
    expect(buildDeskTree(groups, desks, { query: 'cpi' }).total).toBe(1)
  })
})

describe('buildDeskTree — flat', () => {
  const groups = [group('a', 'Macro')]
  const desks = [
    desk('1', 'In a folder', 'a', '2026-03-01T00:00:00.000Z'),
    desk('2', 'Loose', null, '2026-04-01T00:00:00.000Z'),
    desk('3', 'Archived', 'a', '2026-05-01T00:00:00.000Z', true),
  ]

  it('lists every live desk in one column, folders ignored', () => {
    const tree = buildDeskTree(groups, desks, { grouping: 'flat' })
    expect(tree.groups).toEqual([])
    expect(deskIds(tree.desks)).toEqual(['2', '1'])
  })

  it('still respects the archived half and the search', () => {
    expect(deskIds(buildDeskTree(groups, desks, { grouping: 'flat', archived: true }).desks)).toEqual(
      ['3'],
    )
    expect(deskIds(buildDeskTree(groups, desks, { grouping: 'flat', query: 'loose' }).desks)).toEqual(
      ['2'],
    )
  })
})

describe('ordering', () => {
  it('sorts desks newest first, breaking ties by name', () => {
    const rows = [
      desk('1', 'B', null, '2026-01-01T00:00:00.000Z'),
      desk('2', 'A', null, '2026-01-01T00:00:00.000Z'),
      desk('3', 'C', null, '2026-02-01T00:00:00.000Z'),
    ]
    expect(deskIds(sortDesks(rows, 'recent'))).toEqual(['3', '2', '1'])
    expect(deskIds(sortDesks(rows, 'name'))).toEqual(['2', '1', '3'])
  })

  it('sorts a folder by the newest desk anywhere inside it', () => {
    const groups = [group('a', 'Zeta'), group('b', 'Alpha'), group('c', 'Deep', 'b')]
    const desks = [
      desk('1', 'old', 'a', '2026-01-01T00:00:00.000Z'),
      // Three levels down in Alpha, and the newest thing in the library.
      desk('2', 'new', 'c', '2026-09-01T00:00:00.000Z'),
    ]
    expect(ids(buildDeskTree(groups, desks, { sort: 'recent' }).groups)).toEqual(['b', 'a'])
    expect(ids(buildDeskTree(groups, desks, { sort: 'name' }).groups)).toEqual(['b', 'a'])
  })

  it('sinks an empty folder under recent rather than floating it', () => {
    const groups = [group('a', 'Empty'), group('b', 'Has one')]
    const desks = [desk('1', 'x', 'b', '2026-05-01T00:00:00.000Z')]
    expect(ids(buildDeskTree(groups, desks, { sort: 'recent' }).groups)).toEqual(['b', 'a'])
  })
})

describe('subtree questions', () => {
  const groups = [group('a', 'A'), group('b', 'B', 'a'), group('c', 'C', 'b'), group('d', 'D')]

  it('walks a whole subtree', () => {
    expect(subtreeGroupIds(groups, 'a').sort()).toEqual(['a', 'b', 'c'])
    expect(subtreeGroupIds(groups, 'd')).toEqual(['d'])
  })

  it('counts the desks archiving a folder would take with it', () => {
    const desks = [desk('1', 'x', 'c'), desk('2', 'y', 'a'), desk('3', 'z', 'd')]
    expect(deskCountUnder(groups, desks, 'a')).toBe(2)
    expect(deskCountUnder(groups, desks, 'd')).toBe(1)
  })

  it('names a folder by its whole path', () => {
    expect(groupPaths(groups).map((p) => p.label)).toEqual(['A', 'A / B', 'A / B / C', 'D'])
  })

  it('leaves archived folders out of the move targets', () => {
    const withArchived = [...groups, group('e', 'Gone', null, true)]
    expect(groupPaths(withArchived).map((p) => p.id)).not.toContain('e')
  })

  it('lists the folders that have to be open for a desk to be visible', () => {
    expect(ancestorGroupIds(groups, 'c')).toEqual(['c', 'b', 'a'])
    expect(ancestorGroupIds(groups, null)).toEqual([])
  })
})
