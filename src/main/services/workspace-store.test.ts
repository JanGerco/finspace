import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, readdirSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { FinSpaceWorkspaceSummary } from '../../preload/api-types'

// One temp userData per file; each test gets a fresh subdirectory so a stray
// file from one case cannot show up in another's listing.
const ctx = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: { getPath: (name: string) => (name === 'userData' ? ctx.userData : ctx.userData) },
}))
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))

const {
  fileWorkspace,
  isStorableWorkspaceId,
  workspaceFileName,
  normalizeWorkspaceName,
  parseWorkspaceRecord,
  sortSummaries,
  listWorkspaces,
  loadWorkspace,
  saveWorkspace,
  deleteWorkspace,
  WORKSPACE_ENVELOPE_VERSION,
} = await import('./workspace-store')

let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'finspace-ws-'))
  ctx.userData = root
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function workspacesDir(): string {
  return join(root, 'workspaces')
}

describe('isStorableWorkspaceId', () => {
  it.each([
    ['a uuid', '7c9e6679-7425-40de-944b-e07fc1f90ae7'],
    ['a slug', 'morning-perps'],
    // What createWorkspace actually mints. An earlier draft rejected this,
    // which meant every save from the real store silently failed.
    ["the reducer's timestamp id", 'ws_2026-08-23T19:37:12.412Z'],
    ['unicode', 'desk-éçà'],
  ])('accepts %s', (_label, id) => {
    expect(isStorableWorkspaceId(id)).toBe(true)
  })

  it.each([
    ['empty', ''],
    ['too long for the schema', 'a'.repeat(65)],
    ['a control character', `ws${String.fromCharCode(0)}name`],
    ['a newline', `ws${String.fromCharCode(10)}name`],
  ])('rejects %s', (_label, id) => {
    expect(isStorableWorkspaceId(id)).toBe(false)
  })

  it('rejects non-strings', () => {
    expect(isStorableWorkspaceId(null)).toBe(false)
    expect(isStorableWorkspaceId(42)).toBe(false)
    expect(isStorableWorkspaceId({ toString: () => 'ok' })).toBe(false)
  })
})

describe('workspaceFileName', () => {
  it('leaves an already-safe id alone', () => {
    expect(workspaceFileName('morning-perps')).toBe('morning-perps.json')
  })

  it('escapes everything that is not [A-Za-z0-9_-]', () => {
    expect(workspaceFileName('ws_2026-08-23T19:37:12.412Z')).toBe(
      'ws_2026-08-23T19%3A37%3A12%2E412Z.json',
    )
    expect(workspaceFileName('desk (1)')).toBe('desk%20%281%29.json')
  })

  it.each([
    ['traversal', '../settings'],
    ['nested traversal', 'a/../../b'],
    ['posix separator', 'a/b'],
    ['windows separator', String.raw`a\b`],
    ['absolute posix', '/etc/passwd'],
    ['drive letter', 'C:file'],
    ['ntfs stream', 'ws:$DATA'],
    ['bare dots', '..'],
  ])('leaves no separator in the name for %s', (_label, id) => {
    const name = workspaceFileName(id)
    // The whole traversal defense, stated once: whatever the id was, the
    // filename is [A-Za-z0-9_-%] plus the extension, so it cannot climb.
    expect(name).toMatch(/^[A-Za-z0-9_%-]+\.json$/)
  })

  it('sidesteps Windows device names, which no escaping would fix', () => {
    expect(workspaceFileName('con')).toBe('_con.json')
    expect(workspaceFileName('LPT1')).toBe('_LPT1.json')
  })

  it('is deterministic, so load and delete find what save wrote', () => {
    const id = 'ws_2026-08-23T19:37:12.412Z'
    expect(workspaceFileName(id)).toBe(workspaceFileName(id))
  })
})

describe('normalizeWorkspaceName', () => {
  it('trims', () => {
    expect(normalizeWorkspaceName('  BTC Squeeze Watch  ')).toBe('BTC Squeeze Watch')
  })

  it('falls back for empty or non-string input', () => {
    expect(normalizeWorkspaceName('')).toBe('Untitled workspace')
    expect(normalizeWorkspaceName('   ')).toBe('Untitled workspace')
    expect(normalizeWorkspaceName(undefined)).toBe('Untitled workspace')
    expect(normalizeWorkspaceName(12)).toBe('Untitled workspace')
  })

  it('bounds the length', () => {
    expect(normalizeWorkspaceName('x'.repeat(500))).toHaveLength(120)
  })
})

describe('parseWorkspaceRecord', () => {
  const valid = {
    schemaVersion: 1,
    id: 'ws1',
    name: 'Morning Perps',
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-02T00:00:00.000Z',
    workspace: { anything: true },
  }

  it('accepts a well-formed envelope and preserves the opaque body', () => {
    const parsed = parseWorkspaceRecord(valid)
    expect(parsed).not.toBeNull()
    expect(parsed?.workspace).toEqual({ anything: true })
  })

  it('accepts a null body — the protocol layer decides what is meaningful', () => {
    expect(parseWorkspaceRecord({ ...valid, workspace: null })).not.toBeNull()
  })

  it.each([
    ['missing body key', { ...valid, workspace: undefined, ...{} }],
    ['unstorable id', { ...valid, id: '' }],
    ['missing version', { ...valid, schemaVersion: undefined }],
    ['non-numeric version', { ...valid, schemaVersion: '1' }],
    ['missing timestamps', { ...valid, updatedAt: undefined }],
  ])('rejects %s', (_label, raw) => {
    const stripped = JSON.parse(JSON.stringify(raw)) as unknown
    expect(parseWorkspaceRecord(stripped)).toBeNull()
  })

  it('rejects non-objects', () => {
    expect(parseWorkspaceRecord(null)).toBeNull()
    expect(parseWorkspaceRecord('{}')).toBeNull()
  })
})

/** A listing row, unfiled and live — the filing plays no part in ordering. */
function summary(id: string, name: string, updatedAt: string): FinSpaceWorkspaceSummary {
  return { id, name, updatedAt, groupId: null, archivedAt: null }
}

describe('sortSummaries', () => {
  it('puts the most recently updated first', () => {
    const rows = [
      summary('a', 'A', '2026-01-01T00:00:00.000Z'),
      summary('b', 'B', '2026-03-01T00:00:00.000Z'),
      summary('c', 'C', '2026-02-01T00:00:00.000Z'),
    ]
    expect(sortSummaries(rows).map((r) => r.id)).toEqual(['b', 'c', 'a'])
  })

  it('breaks ties by name so equal timestamps are stably ordered', () => {
    const t = '2026-01-01T00:00:00.000Z'
    const rows = [
      summary('2', 'Zulu', t),
      summary('1', 'Alpha', t),
    ]
    expect(sortSummaries(rows).map((r) => r.name)).toEqual(['Alpha', 'Zulu'])
  })

  it('does not mutate its input', () => {
    const rows = [
      summary('a', 'A', '2026-01-01T00:00:00.000Z'),
      summary('b', 'B', '2026-03-01T00:00:00.000Z'),
    ]
    sortSummaries(rows)
    expect(rows.map((r) => r.id)).toEqual(['a', 'b'])
  })
})

describe('save / load / delete', () => {
  it('round-trips an opaque body and stamps the envelope', async () => {
    const body = { windows: [{ type: 'chart', config: { symbol: 'BTC' } }], nested: { n: 1 } }
    const summary = await saveWorkspace({ id: 'ws1', name: 'BTC Squeeze Watch', workspace: body })

    expect(summary).toEqual({
      id: 'ws1',
      name: 'BTC Squeeze Watch',
      updatedAt: expect.any(String),
      groupId: null,
      archivedAt: null,
    })

    const loaded = await loadWorkspace('ws1')
    expect(loaded?.schemaVersion).toBe(WORKSPACE_ENVELOPE_VERSION)
    expect(loaded?.workspace).toEqual(body)
  })

  it('writes one file per workspace, named by id', async () => {
    await saveWorkspace({ id: 'ws1', name: 'One', workspace: {} })
    expect(() => readFileSync(join(workspacesDir(), 'ws1.json'), 'utf8')).not.toThrow()
  })

  it('preserves createdAt across overwrites and moves updatedAt', async () => {
    let clock = '2026-01-01T00:00:00.000Z'
    await saveWorkspace({ id: 'ws1', name: 'One', workspace: { v: 1 } }, () => clock)
    clock = '2026-06-01T00:00:00.000Z'
    await saveWorkspace({ id: 'ws1', name: 'One renamed', workspace: { v: 2 } }, () => clock)

    const loaded = await loadWorkspace('ws1')
    expect(loaded?.createdAt).toBe('2026-01-01T00:00:00.000Z')
    expect(loaded?.updatedAt).toBe('2026-06-01T00:00:00.000Z')
    expect(loaded?.name).toBe('One renamed')
    expect(loaded?.workspace).toEqual({ v: 2 })
  })

  it('keeps an id that looks like a path inside the workspaces directory', async () => {
    const summary = await saveWorkspace({ id: '../escaped', name: 'Sneaky', workspace: { v: 1 } })
    expect(summary?.id).toBe('../escaped')

    // Nothing landed beside the workspaces directory...
    expect(existsSync(join(root, 'escaped.json'))).toBe(false)
    expect(readdirSync(root).sort()).toEqual(['workspaces'])
    // ...and the id still round-trips, because the escaping is deterministic.
    expect((await loadWorkspace('../escaped'))?.workspace).toEqual({ v: 1 })
  })

  it('refuses an id no escaping makes sensible', async () => {
    expect(await saveWorkspace({ id: '', name: 'Nope', workspace: {} })).toBeNull()
    expect(await saveWorkspace({ id: 'a'.repeat(65), name: 'Nope', workspace: {} })).toBeNull()
    expect(await loadWorkspace('')).toBeNull()
  })

  it('round-trips the id the reducer actually mints', async () => {
    const id = 'ws_2026-08-23T19:37:12.412Z'
    expect(await saveWorkspace({ id, name: 'Morning Perps', workspace: { v: 1 } })).not.toBeNull()
    expect((await loadWorkspace(id))?.name).toBe('Morning Perps')
    expect((await listWorkspaces()).map((r) => r.id)).toEqual([id])
  })

  it('deletes, and reports whether anything was deleted', async () => {
    await saveWorkspace({ id: 'ws1', name: 'One', workspace: {} })
    expect(await deleteWorkspace('ws1')).toBe(true)
    expect(await loadWorkspace('ws1')).toBeNull()
    expect(await deleteWorkspace('ws1')).toBe(false)
    expect(await deleteWorkspace('')).toBe(false)
  })

  it('returns null rather than throwing for an unknown id', async () => {
    expect(await loadWorkspace('nope')).toBeNull()
  })
})

describe('listWorkspaces', () => {
  it('returns an empty list on a cold userData, creating the directory', async () => {
    expect(await listWorkspaces()).toEqual([])
  })

  it('returns the envelope only — never the body', async () => {
    await saveWorkspace({ id: 'ws1', name: 'One', workspace: { huge: 'body' } })
    const [row] = await listWorkspaces()
    expect(Object.keys(row).sort()).toEqual(['archivedAt', 'groupId', 'id', 'name', 'updatedAt'])
  })

  it('skips files that are not readable envelopes instead of failing the list', async () => {
    await saveWorkspace({ id: 'good', name: 'Good', workspace: {} })
    mkdirSync(workspacesDir(), { recursive: true })
    writeFileSync(join(workspacesDir(), 'broken.json'), '{ not json', 'utf8')
    writeFileSync(join(workspacesDir(), 'wrong-shape.json'), '{"hello":true}', 'utf8')
    writeFileSync(join(workspacesDir(), 'notes.txt'), 'ignored', 'utf8')

    expect((await listWorkspaces()).map((r) => r.id)).toEqual(['good'])
  })
})

/* ── Filing ──────────────────────────────────────────────────────────────
   Where a desk sits in the library, and whether it is still in it. Both live
   on the envelope, which is why moving and archiving cost one small write and
   never risk the layout.                                                    */

describe('filing', () => {
  it('defaults a desk to unfiled and live', async () => {
    const summary = await saveWorkspace({ id: 'ws1', name: 'One', workspace: {} })
    expect(summary).toMatchObject({ groupId: null, archivedAt: null })
  })

  it('files a desk on the save that creates it', async () => {
    expect(
      await saveWorkspace({ id: 'ws1', name: 'One', workspace: {}, groupId: 'grp_a' }),
    ).toMatchObject({ groupId: 'grp_a' })
  })

  it('KEEPS the filing across a re-save that does not mention it', async () => {
    await saveWorkspace({ id: 'ws1', name: 'One', workspace: { v: 1 }, groupId: 'grp_a' })
    // Writing a desk back to its row is the commonest action in the app; if it
    // reset groupId, every save would quietly empty the folder it was filed in.
    const again = await saveWorkspace({ id: 'ws1', name: 'One', workspace: { v: 2 } })
    expect(again?.groupId).toBe('grp_a')
  })

  it('moves a desk out of a group when a save says null', async () => {
    await saveWorkspace({ id: 'ws1', name: 'One', workspace: {}, groupId: 'grp_a' })
    expect((await saveWorkspace({ id: 'ws1', name: 'One', workspace: {}, groupId: null }))?.groupId)
      .toBeNull()
  })

  it('un-archives a desk that is saved into', async () => {
    await saveWorkspace({ id: 'ws1', name: 'One', workspace: {} })
    await fileWorkspace('ws1', { archivedAt: '2026-06-01T00:00:00.000Z' })
    expect((await saveWorkspace({ id: 'ws1', name: 'One', workspace: {} }))?.archivedAt).toBeNull()
  })

  it('reads a desk written before the envelope had filing on it', async () => {
    mkdirSync(workspacesDir(), { recursive: true })
    writeFileSync(
      join(workspacesDir(), 'old.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'old',
        name: 'From last month',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        workspace: { v: 1 },
      }),
      'utf8',
    )
    expect(await loadWorkspace('old')).toMatchObject({ groupId: null, archivedAt: null })
    expect((await listWorkspaces())[0]).toMatchObject({ id: 'old', groupId: null })
  })
})

describe('fileWorkspace', () => {
  it('moves a desk without reading or rewriting its body', async () => {
    await saveWorkspace({ id: 'ws1', name: 'One', workspace: { keep: 'me' } })
    expect(await fileWorkspace('ws1', { groupId: 'grp_a' })).toMatchObject({ groupId: 'grp_a' })
    expect((await loadWorkspace('ws1'))?.workspace).toEqual({ keep: 'me' })
  })

  it('leaves updatedAt alone — a move is not a change to the desk', async () => {
    await saveWorkspace(
      { id: 'ws1', name: 'One', workspace: {} },
      () => '2026-01-01T00:00:00.000Z',
    )
    await fileWorkspace('ws1', { groupId: 'grp_a' })
    // The sidebar sorts by this; a move that shuffled the order would make the
    // list jump under the cursor that just dropped the row.
    expect((await loadWorkspace('ws1'))?.updatedAt).toBe('2026-01-01T00:00:00.000Z')
  })

  it('changes only the half it was given', async () => {
    await saveWorkspace({ id: 'ws1', name: 'One', workspace: {}, groupId: 'grp_a' })
    const archived = await fileWorkspace('ws1', { archivedAt: '2026-06-01T00:00:00.000Z' })
    expect(archived).toMatchObject({ groupId: 'grp_a', archivedAt: '2026-06-01T00:00:00.000Z' })
    const restored = await fileWorkspace('ws1', { archivedAt: null })
    expect(restored).toMatchObject({ groupId: 'grp_a', archivedAt: null })
  })

  it('returns null for a desk that is not there, rather than creating one', async () => {
    expect(await fileWorkspace('nope', { groupId: 'grp_a' })).toBeNull()
    expect(await fileWorkspace('', { groupId: 'grp_a' })).toBeNull()
    expect(await listWorkspaces()).toEqual([])
  })
})
