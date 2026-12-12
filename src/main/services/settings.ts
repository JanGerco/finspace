import { app } from 'electron'
import { readFile, writeFile, mkdir, rename } from 'fs/promises'
import { existsSync } from 'fs'
import { join, dirname } from 'path'
import { getLogger } from './logger'

/**
 * App settings — one small JSON blob at userData/settings.json.
 *
 * Everything here is plaintext, on purpose: a user can read and hand-edit the
 * file. FinSpace holds NO secrets. The agent runs on the user's Claude Code
 * subscription through the Agent SDK, which owns its own credentials, so this
 * app has no API key to encrypt and no keystore to depend on.
 *
 * The persisted shape is loose on purpose: unknown keys survive a write, and
 * missing keys are normal, so a new field never needs a migration.
 */

const logger = getLogger('settings')

export interface Settings {
  session?: {
    /** The workspace that was open at quit, restored on next boot. Session
     *  state rather than a preference, but it lives here because main is the
     *  one authority — renderer localStorage would be a second one. */
    lastWorkspaceId?: string | null
  }
  account?: {
    /** The public Hyperliquid address this install watches.
     *
     *  APP-LEVEL, not desk-level. It used to live in `workspace.context`, and
     *  that was the wrong home: a save snapshots the whole context and a load
     *  replaces it, so every desk saved before the address was pasted came
     *  back with no account, and opening one silently disconnected the account
     *  the user had just added. A person has one wallet, not one per desk.
     *
     *  Still no secret: a public address is an identifier, and everything a
     *  read-only app must never ask for is still absent from this file. */
    address?: string | null
  }
}

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

let cache: Settings | null = null

async function load(): Promise<Settings> {
  if (cache) return cache
  const path = settingsPath()
  if (!existsSync(path)) {
    cache = {}
    return cache
  }
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    cache = parsed && typeof parsed === 'object' ? (parsed as Settings) : {}
  } catch (err) {
    logger.warn(`unreadable settings.json, starting fresh: ${err}`)
    cache = {}
  }
  return cache
}

async function save(next: Settings): Promise<void> {
  cache = next
  const path = settingsPath()
  if (!existsSync(dirname(path))) await mkdir(dirname(path), { recursive: true })
  // Write-then-rename: a crash mid-write must not leave a truncated file that
  // takes the last-open workspace with it.
  const tmp = `${path}.tmp`
  await writeFile(tmp, JSON.stringify(next, null, 2), 'utf8')
  await rename(tmp, path)
}

/** Warm the in-memory cache from disk. Call once during boot. */
export async function warmSettingsCache(): Promise<void> {
  await load()
}

export async function getLastWorkspaceId(): Promise<string | null> {
  const s = await load()
  return s.session?.lastWorkspaceId ?? null
}

export async function setLastWorkspaceId(id: string | null): Promise<void> {
  const s = await load()
  s.session = { ...s.session, lastWorkspaceId: id }
  await save(s)
}

/** The address the app watches, or null if no account has been added yet —
 *  a real state, not a missing default. */
export async function getAccountAddress(): Promise<string | null> {
  const s = await load()
  return s.account?.address ?? null
}

/** Callers pass an address main has ALREADY validated. This function does not
 *  re-check the format: `parseFeedKey` is the one validator (see ipc/account.ts),
 *  and a second, laxer one here would let a shape through that no feed can key
 *  on and that would come back at boot looking authoritative. */
export async function setAccountAddress(address: string | null): Promise<void> {
  const s = await load()
  s.account = { ...s.account, address }
  await save(s)
}

/** Test seam — drops the memoized blob so a test can point userData
 *  somewhere else between cases. */
export function __resetSettingsCacheForTests(): void {
  cache = null
}
