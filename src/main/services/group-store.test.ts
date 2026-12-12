import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// One temp userData per test, as in workspace-store.test.ts — the group store
// and the workspace store share it, and archiving a group writes to both.
const ctx = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => ctx.userData },
}))
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))

const {
  normalizeGroupName,
  parseGroup,
  subtreeIds,
  depthOf,
  canReparent,
  listGroups,
  createGroup,
  updateGroup,
  setGroupArchived,
  deleteGroup,
  MAX_GROUP_DEPTH,
} = await import('./group-store')

const { saveWorkspace, listWorkspaces } = await import('./workspace-store')

let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'finspace-groups-'))
  ctx.userData = root
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const groupsFile = (): string => join(root, 'desk-groups.json')

/** A clock that never repeats, so ids are distinct without sleeping. */
function ticking(start = 0): () => string {
  let n = start
  return () => new Date(Date.UTC(2026, 0, 1, 0, 0, (n += 1))).toISOString()
}

async function makeTree(): Promise<Record<string, string>> {
  const now = ticking()
  const macro = await createGroup({ name: 'Macro' }, now)
  const rates = await createGroup({ name: 'Rates', parentId: macro!.id }, now)
  const deep = await createGroup({ name: 'Deep', parentId: rates!.id }, now)
  const scratch = await createGroup({ name: 'Scratch' }, now)
  return { macro: macro!.id, rates: rates!.id, deep: deep!.id, scratch: scratch!.id }
}

describe('normalizeGroupName', () => {
  it('trims, and falls back rather than refusing an empty name', () => {
    expect(normalizeGroupName('  Macro  ')).toBe('Macro')
    expect(normalizeGroupName('')).toBe('New group')
    expect(normalizeGroupName(undefined)).toBe('New group')
  })

  it('bounds a pathological name', () => {
    expect(normalizeGroupName('x'.repeat(500))).toHaveLength(80)
  })
})

describe('parseGroup', () => {
  it('reads a row we wrote', () => {
    expect(
      parseGroup({ id: 'g1', name: 'Macro', parentId: null, createdAt: 'x', archivedAt: null }),
    ).toEqual({ id: 'g1', name: 'Macro', parentId: null, createdAt: 'x', archivedAt: null })
  })

  it('drops anything that is not a group', () => {
    expect(parseGroup(null)).toBeNull()
    expect(parseGroup({ name: 'no id', createdAt: 'x' })).toBeNull()
    expect(parseGroup({ id: 'g1', createdAt: 42 })).toBeNull()
  })

  it('breaks a self-parented row rather than looping on it', () => {
    expect(parseGroup({ id: 'g1', name: 'x', parentId: 'g1', createdAt: 'x' })?.parentId).toBeNull()
  })
})

describe('the tree, as functions', () => {
  const rows = [
    { id: 'a', name: 'A', parentId: null, createdAt: 'x', archivedAt: null },
    { id: 'b', name: 'B', parentId: 'a', createdAt: 'x', archivedAt: null },
    { id: 'c', name: 'C', parentId: 'b', createdAt: 'x', archivedAt: null },
    { id: 'd', name: 'D', parentId: null, createdAt: 'x', archivedAt: null },
  ]

  it('walks a subtree', () => {
    expect(subtreeIds(rows, 'a').sort()).toEqual(['a', 'b', 'c'])
  })

  it('measures depth from the top level', () => {
    expect(depthOf(rows, null)).toBe(0)
    expect(depthOf(rows, 'a')).toBe(1)
    expect(depthOf(rows, 'c')).toBe(3)
  })

  it('refuses a move into a group’s own subtree', () => {
    expect(canReparent(rows, 'a', 'c')).toBe(false)
    expect(canReparent(rows, 'a', 'a')).toBe(false)
    expect(canReparent(rows, 'a', 'd')).toBe(true)
    expect(canReparent(rows, 'a', null)).toBe(true)
  })

  it('refuses a move that would push a subtree past the depth cap', () => {
    // A chain exactly as deep as folders go, plus a two-deep branch to move
    // into its bottom.
    const chain = Array.from({ length: MAX_GROUP_DEPTH - 1 }, (_v, i) => ({
      id: `n${i}`,
      name: `N${i}`,
      parentId: i === 0 ? null : `n${i - 1}`,
      createdAt: 'x',
      archivedAt: null,
    }))
    const deepest = chain[chain.length - 1].id
    expect(canReparent([...chain, ...rows], 'a', deepest)).toBe(false)
  })
})

describe('createGroup', () => {
  it('mints a group at the top level', async () => {
    const made = await createGroup({ name: 'Macro' }, ticking())
    expect(made).toMatchObject({ name: 'Macro', parentId: null, archivedAt: null })
    expect(made?.id.startsWith('grp_')).toBe(true)
    expect(await listGroups()).toHaveLength(1)
  })

  it('nests one inside another', async () => {
    const { macro, rates } = await makeTree()
    const groups = await listGroups()
    expect(groups.find((g) => g.id === rates)?.parentId).toBe(macro)
  })

  it('refuses a parent that is not there', async () => {
    expect(await createGroup({ name: 'x', parentId: 'nope' }, ticking())).toBeNull()
  })

  it('refuses to nest past the depth cap', async () => {
    const now = ticking()
    let parentId: string | null = null
    for (let i = 0; i < MAX_GROUP_DEPTH - 1; i += 1) {
      const made = await createGroup({ name: `n${i}`, parentId }, now)
      expect(made).not.toBeNull()
      parentId = made!.id
    }
    expect(await createGroup({ name: 'one too deep', parentId }, now)).toBeNull()
  })

  it('does not collide on ids minted in the same instant', async () => {
    const frozen = (): string => '2026-01-01T00:00:00.000Z'
    const a = await createGroup({ name: 'a' }, frozen)
    const b = await createGroup({ name: 'b' }, frozen)
    expect(a?.id).not.toBe(b?.id)
  })
})

describe('updateGroup', () => {
  it('renames in place', async () => {
    const { macro } = await makeTree()
    expect(await updateGroup({ id: macro, name: 'Macro desks' })).toMatchObject({
      id: macro,
      name: 'Macro desks',
    })
  })

  it('re-parents', async () => {
    const { scratch, macro } = await makeTree()
    expect((await updateGroup({ id: scratch, parentId: macro }))?.parentId).toBe(macro)
  })

  it('lifts a group back to the top level', async () => {
    const { rates } = await makeTree()
    expect((await updateGroup({ id: rates, parentId: null }))?.parentId).toBeNull()
  })

  it('refuses a move into its own subtree, leaving the tree as it was', async () => {
    const { macro, deep } = await makeTree()
    expect(await updateGroup({ id: macro, parentId: deep })).toBeNull()
    expect((await listGroups()).find((g) => g.id === macro)?.parentId).toBeNull()
  })

  it('returns null for a group that is not there', async () => {
    expect(await updateGroup({ id: 'nope', name: 'x' })).toBeNull()
  })
})

describe('setGroupArchived', () => {
  async function withDesks(): Promise<Record<string, string>> {
    const ids = await makeTree()
    await saveWorkspace({ id: 'ws_1', name: 'In deep', workspace: {}, groupId: ids.deep })
    await saveWorkspace({ id: 'ws_2', name: 'In macro', workspace: {}, groupId: ids.macro })
    await saveWorkspace({ id: 'ws_3', name: 'Elsewhere', workspace: {}, groupId: ids.scratch })
    return ids
  }

  it('archives the whole subtree — groups and the desks in them', async () => {
    const { macro, rates, deep, scratch } = await withDesks()
    const touched = await setGroupArchived(macro, true)

    const groups = await listGroups()
    const archived = (id: string): boolean =>
      groups.find((g) => g.id === id)?.archivedAt !== null && groups.find((g) => g.id === id) !== undefined
    expect(archived(macro)).toBe(true)
    expect(archived(rates)).toBe(true)
    expect(archived(deep)).toBe(true)
    expect(archived(scratch)).toBe(false)

    const desks = await listWorkspaces()
    const stamped = (id: string): boolean => desks.find((d) => d.id === id)?.archivedAt !== null
    expect(stamped('ws_1')).toBe(true)
    expect(stamped('ws_2')).toBe(true)
    expect(stamped('ws_3')).toBe(false)

    // Three groups plus two desks.
    expect(touched).toBe(5)
  })

  it('never touches a saved body', async () => {
    const { macro } = await makeTree()
    await saveWorkspace({ id: 'ws_1', name: 'x', workspace: { keep: 'me' }, groupId: macro })
    await setGroupArchived(macro, true)
    const { loadWorkspace } = await import('./workspace-store')
    expect((await loadWorkspace('ws_1'))?.workspace).toEqual({ keep: 'me' })
  })

  it('restores the subtree it archived', async () => {
    const { macro } = await withDesks()
    await setGroupArchived(macro, true)
    await setGroupArchived(macro, false)
    expect((await listGroups()).every((g) => g.archivedAt === null)).toBe(true)
    expect((await listWorkspaces()).every((d) => d.archivedAt === null)).toBe(true)
  })

  it('does nothing for a group that is not there', async () => {
    await makeTree()
    expect(await setGroupArchived('nope', true)).toBe(0)
  })
})

describe('deleteGroup', () => {
  it('removes the folder and lifts its contents to the parent', async () => {
    const { macro, rates, deep } = await makeTree()
    await saveWorkspace({ id: 'ws_1', name: 'In rates', workspace: {}, groupId: rates })

    expect(await deleteGroup(rates)).toBe(true)

    const groups = await listGroups()
    expect(groups.map((g) => g.id)).not.toContain(rates)
    // Deep was inside Rates; it is now inside Macro rather than orphaned.
    expect(groups.find((g) => g.id === deep)?.parentId).toBe(macro)
    // And the desk came up with it.
    expect((await listWorkspaces()).find((d) => d.id === 'ws_1')?.groupId).toBe(macro)
  })

  it('lifts a top-level folder’s contents to the top level', async () => {
    const { macro, rates } = await makeTree()
    await saveWorkspace({ id: 'ws_1', name: 'x', workspace: {}, groupId: macro })
    await deleteGroup(macro)
    expect((await listGroups()).find((g) => g.id === rates)?.parentId).toBeNull()
    expect((await listWorkspaces()).find((d) => d.id === 'ws_1')?.groupId).toBeNull()
  })

  it('deletes no desk', async () => {
    const { macro } = await makeTree()
    await saveWorkspace({ id: 'ws_1', name: 'x', workspace: {}, groupId: macro })
    await deleteGroup(macro)
    expect(await listWorkspaces()).toHaveLength(1)
  })

  it('returns false for a group that is not there', async () => {
    expect(await deleteGroup('nope')).toBe(false)
  })
})

describe('the file on disk', () => {
  it('starts empty when there is none', async () => {
    expect(existsSync(groupsFile())).toBe(false)
    expect(await listGroups()).toEqual([])
  })

  it('starts fresh rather than throwing on an unreadable file', async () => {
    writeFileSync(groupsFile(), '{ not json', 'utf8')
    expect(await listGroups()).toEqual([])
  })

  it('drops a row that is not a group and keeps the rest', async () => {
    writeFileSync(
      groupsFile(),
      JSON.stringify([
        { id: 'good', name: 'Keep', parentId: null, createdAt: 'x', archivedAt: null },
        { name: 'no id' },
      ]),
      'utf8',
    )
    expect((await listGroups()).map((g) => g.id)).toEqual(['good'])
  })

  it('promotes a hand-edited orphan to the top level rather than hiding it', async () => {
    writeFileSync(
      groupsFile(),
      JSON.stringify([{ id: 'g', name: 'Orphan', parentId: 'gone', createdAt: 'x' }]),
      'utf8',
    )
    expect((await listGroups())[0].parentId).toBeNull()
  })

  it('writes readable JSON', async () => {
    await createGroup({ name: 'Macro' }, ticking())
    expect(JSON.parse(readFileSync(groupsFile(), 'utf8'))).toHaveLength(1)
  })
})
