import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, readdirSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join, resolve } from 'path'
import { fileURLToPath } from 'url'
import { IPC } from '../../shared/ipc-channels'

const ctx = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({ app: { getPath: () => ctx.userData } }))
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))

const {
  getAccountAddress,
  getLastWorkspaceId,
  setAccountAddress,
  setLastWorkspaceId,
  __resetSettingsCacheForTests,
} = await import('./settings')

const ADDRESS = '0x1234567890abcdef1234567890abcdef12345678'

let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'finspace-settings-'))
  ctx.userData = root
  __resetSettingsCacheForTests()
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('last-open workspace', () => {
  it('round-trips and clears', async () => {
    expect(await getLastWorkspaceId()).toBeNull()
    await setLastWorkspaceId('ws1')
    expect(await getLastWorkspaceId()).toBe('ws1')
    await setLastWorkspaceId(null)
    expect(await getLastWorkspaceId()).toBeNull()
  })

  it('survives a process restart', async () => {
    await setLastWorkspaceId('ws1')
    __resetSettingsCacheForTests()
    expect(await getLastWorkspaceId()).toBe('ws1')
  })

  it('tolerates a corrupt settings.json instead of failing boot', async () => {
    await setLastWorkspaceId('ws1')
    __resetSettingsCacheForTests()
    const { writeFileSync } = await import('fs')
    writeFileSync(join(root, 'settings.json'), '{ truncated', 'utf8')
    expect(await getLastWorkspaceId()).toBeNull()
  })

  it('writes plaintext a human can read and hand-edit', async () => {
    await setLastWorkspaceId('ws1')
    expect(readFileSync(join(root, 'settings.json'), 'utf8')).toContain('ws1')
  })
})

describe('the account', () => {
  it('round-trips and clears', async () => {
    expect(await getAccountAddress()).toBeNull()
    await setAccountAddress(ADDRESS)
    expect(await getAccountAddress()).toBe(ADDRESS)
    await setAccountAddress(null)
    expect(await getAccountAddress()).toBeNull()
  })

  it('survives a process restart — which is the entire reason it is here', async () => {
    // A wallet kept in a saved desk came back only if you reopened that desk.
    // Kept here, it comes back because the app came back.
    await setAccountAddress(ADDRESS)
    __resetSettingsCacheForTests()
    expect(await getAccountAddress()).toBe(ADDRESS)
  })

  it('does not disturb the workspace this file already remembered', async () => {
    await setLastWorkspaceId('ws1')
    await setAccountAddress(ADDRESS)
    __resetSettingsCacheForTests()
    expect(await getLastWorkspaceId()).toBe('ws1')
    expect(await getAccountAddress()).toBe(ADDRESS)
  })

  it('is a public identifier in plaintext, not a secret in disguise', async () => {
    await setAccountAddress(ADDRESS)
    const raw = readFileSync(join(root, 'settings.json'), 'utf8')
    expect(raw).toContain(ADDRESS)
    expect(raw).not.toMatch(/key|seed|mnemonic|signature/i)
  })
})

/**
 * FinSpace holds NO credential.
 *
 * The agent runs on the user's Claude Code subscription, which the Agent SDK
 * owns, so there is no API key to store, encrypt, or leak. This used to be a
 * weaker property — "the key exists but the renderer cannot read it" — and the
 * strongest way to keep it true is for the plumbing not to exist at all.
 *
 * These assert against the source, because absence is not something a unit
 * test of a function can demonstrate.
 */
describe('the app stores no secret', () => {
  // `new URL(rel, import.meta.url)` mangles a Windows drive letter — resolve
  // through the path module instead.
  const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
  const read = (rel: string): string => readFileSync(join(srcRoot, rel), 'utf8')

  function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
      const full = join(dir, entry)
      if (statSync(full).isDirectory()) return walk(full)
      return /\.tsx?$/.test(entry) ? [full] : []
    })
  }

  it('exposes no key channel at all', () => {
    expect(Object.values(IPC).filter((name) => /key|secret|token/i.test(name))).toEqual([])
  })

  it('declares no key method on the renderer API surface', () => {
    expect(read('preload/api-types.ts')).not.toMatch(/ApiKey|apiKey/)
  })

  it('never reaches for the OS keystore anywhere in the app', () => {
    // safeStorage is the only way an Electron app persists a secret. If this
    // fails, something started storing one again.
    const offenders = walk(srcRoot)
      .filter((file) => !file.endsWith('settings.test.ts'))
      .filter((file) => /safeStorage/.test(readFileSync(file, 'utf8')))
    expect(offenders).toEqual([])
  })

  it('keeps the settings blob free of anything sensitive', async () => {
    await setLastWorkspaceId('ws1')
    const blob = readFileSync(join(root, 'settings.json'), 'utf8')
    expect(blob).not.toMatch(/key|secret|token/i)
  })
})
