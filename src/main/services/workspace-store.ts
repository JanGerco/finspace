import { app } from 'electron'
import { readFile, writeFile, mkdir, readdir, rename, unlink } from 'fs/promises'
import { join } from 'path'
import { getLogger } from './logger'
import type {
  FinSpaceDeskFiling,
  FinSpaceSaveWorkspaceRequest,
  FinSpaceWorkspaceRecord,
  FinSpaceWorkspaceSummary,
} from '../../preload/api-types'

/**
 * Saved workspaces — one JSON file per workspace under userData/workspaces/.
 *
 * OWNERSHIP: the body of a workspace belongs to the workspace protocol layer,
 * not to this store. We persist it as `unknown` and never inspect it, so the
 * protocol can change shape without touching main. What main DOES own is the
 * envelope: the id, the human name, the timestamps, and `schemaVersion` — the
 * one field a future migration needs in order to know what it is reading.
 *
 * The record types live in src/preload/api-types because they are the IPC
 * surface contract, shared by main, preload and renderer alike.
 */

const logger = getLogger('workspace-store')

/** Bump when the ENVELOPE changes. The body carries its own version, set by
 *  the workspace protocol; this number says nothing about it. */
export const WORKSPACE_ENVELOPE_VERSION = 1

/**
 * Ids are minted by the workspace layer, not by this store, and they are not
 * filename-shaped: `createWorkspace` produces `ws_<ISO-8601>`, which carries
 * `:` and `.` — the first is illegal in a Windows filename, the second only
 * awkward. An earlier draft here demanded `[A-Za-z0-9_-]` and rejected
 * everything else, which meant every save from the real store failed.
 *
 * So the id is NOT the filename. It is escaped down to `[A-Za-z0-9_-]` and
 * `%XX`, which keeps the path-traversal guarantee by construction — `.`, `/`,
 * `\`, `:` and every other separator escape, so nothing an id contains can
 * reach outside the workspaces directory — while letting the layer that owns
 * ids keep owning them. Nothing ever decodes a filename: the real id is
 * stored inside the envelope, which is where listing reads it from.
 *
 * What is still rejected is what no encoding makes sensible: an empty id, one
 * longer than the schema allows, or one carrying control characters.
 */
export function isStorableWorkspaceId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    // The workspace schema caps ids at 64 characters; anything longer did not
    // come from the reducer.
    id.length <= 64 &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f]/.test(id)
  )
}

/** Windows refuses these as filenames whatever the extension, and an id of
 *  "con" survives escaping unchanged. Prefixing is enough — the file is only
 *  ever found through this same function. */
const RESERVED_DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** The on-disk name for an id. Deterministic, so load and delete find what
 *  save wrote without a lookup table. */
export function workspaceFileName(id: string): string {
  // encodeURIComponent handles multi-byte characters correctly but leaves
  // `.!~*'()` alone; escape those too so the output is strictly
  // [A-Za-z0-9_-%].
  const escaped = encodeURIComponent(id).replace(
    /[.!~*'()]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return RESERVED_DEVICE_NAME.test(escaped) ? `_${escaped}.json` : `${escaped}.json`
}

/** A stored name is human text; we only bound it so a pathological value
 *  can't bloat the listing or the top bar. */
export function normalizeWorkspaceName(name: unknown): string {
  const s = typeof name === 'string' ? name.trim() : ''
  if (!s) return 'Untitled workspace'
  return s.length > 120 ? s.slice(0, 120) : s
}

/** An optional string field, read as null when it is missing or is anything
 *  else. Both filing fields are absent from every desk saved before the
 *  library grew folders, and "no group / not archived" is the right reading
 *  of that — a desk from last month must not disappear because the envelope
 *  learned two new keys. */
function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

/** Where a record says it is filed. Split out because both the parser and the
 *  envelope patcher need exactly this, and a second copy is how the listing
 *  and the sidebar start disagreeing. */
export function parseFiling(raw: Record<string, unknown>): FinSpaceDeskFiling {
  return { groupId: optionalString(raw.groupId), archivedAt: optionalString(raw.archivedAt) }
}

/** Parse a file we wrote earlier. Returns null for anything that no longer
 *  looks like an envelope — a half-written file or a hand-edit — so a single
 *  bad file degrades the listing by one row instead of failing the boot. */
export function parseWorkspaceRecord(raw: unknown): FinSpaceWorkspaceRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (!isStorableWorkspaceId(r.id)) return null
  if (typeof r.schemaVersion !== 'number') return null
  if (typeof r.createdAt !== 'string' || typeof r.updatedAt !== 'string') return null
  if (!('workspace' in r)) return null
  return {
    schemaVersion: r.schemaVersion,
    id: r.id,
    name: normalizeWorkspaceName(r.name),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    ...parseFiling(r),
    workspace: r.workspace,
  }
}

/** The listing row a record reduces to. One function, so a new envelope field
 *  reaches the sidebar by being added here rather than in three call sites. */
export function summarize(record: FinSpaceWorkspaceRecord): FinSpaceWorkspaceSummary {
  return {
    id: record.id,
    name: record.name,
    updatedAt: record.updatedAt,
    groupId: record.groupId,
    archivedAt: record.archivedAt,
  }
}

/** Newest first — the listing is a "resume what you were doing" list, and
 *  ties fall back to name so the order is stable across equal timestamps. */
export function sortSummaries(rows: FinSpaceWorkspaceSummary[]): FinSpaceWorkspaceSummary[] {
  return [...rows].sort((a, b) => {
    if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1
    return a.name.localeCompare(b.name)
  })
}

function workspacesDir(): string {
  return join(app.getPath('userData'), 'workspaces')
}

function workspacePath(id: string): string {
  return join(workspacesDir(), workspaceFileName(id))
}

async function ensureDir(): Promise<string> {
  const dir = workspacesDir()
  await mkdir(dir, { recursive: true })
  return dir
}

async function readFileRecord(path: string): Promise<FinSpaceWorkspaceRecord | null> {
  try {
    const raw: unknown = JSON.parse(await readFile(path, 'utf8'))
    return parseWorkspaceRecord(raw)
  } catch {
    return null
  }
}

async function readRecord(id: string): Promise<FinSpaceWorkspaceRecord | null> {
  return readFileRecord(workspacePath(id))
}

/** id + name + updatedAt only. Bodies can be large and the picker never
 *  needs them, so listing does not pay to deserialize a grid of windows. */
export async function listWorkspaces(): Promise<FinSpaceWorkspaceSummary[]> {
  const dir = await ensureDir()
  const files = await readdir(dir)
  const rows: FinSpaceWorkspaceSummary[] = []
  for (const file of files) {
    if (!file.endsWith('.json')) continue
    // Read the id out of the envelope rather than out of the filename: the
    // filename is an escaped derivative, and decoding it back would be a
    // second, weaker source of truth for the same fact.
    const record = await readFileRecord(join(dir, file))
    if (!record) {
      logger.warn(`skipping unreadable workspace file: ${file}`)
      continue
    }
    rows.push(summarize(record))
  }
  return sortSummaries(rows)
}

export async function loadWorkspace(id: unknown): Promise<FinSpaceWorkspaceRecord | null> {
  if (!isStorableWorkspaceId(id)) return null
  return readRecord(id)
}

/**
 * Create or overwrite by id. `createdAt` is preserved from the existing
 * record so "saved on" survives every subsequent save.
 *
 * `now` is injected rather than read from the clock so the write path is
 * testable; callers in main pass nothing.
 */
export async function saveWorkspace(
  req: FinSpaceSaveWorkspaceRequest,
  now: () => string = () => new Date().toISOString(),
): Promise<FinSpaceWorkspaceSummary | null> {
  if (!isStorableWorkspaceId(req?.id)) {
    logger.warn(`refusing to save workspace with unstorable id: ${String(req?.id)}`)
    return null
  }
  await ensureDir()
  const existing = await readRecord(req.id)
  const stamp = now()
  const record: FinSpaceWorkspaceRecord = {
    schemaVersion: WORKSPACE_ENVELOPE_VERSION,
    id: req.id,
    name: normalizeWorkspaceName(req.name),
    createdAt: existing?.createdAt ?? stamp,
    updatedAt: stamp,
    // Filing SURVIVES a save. Writing a desk back to the row it came from is
    // the commonest action in the app, and if it reset `groupId` every save
    // would quietly empty the folder the user filed it in. A caller that
    // means to move it says so; everything else inherits.
    groupId: req.groupId !== undefined ? req.groupId : (existing?.groupId ?? null),
    // Saving a desk brings it BACK. You cannot be looking at an archived desk
    // and pressing save without having un-archived it in every sense that
    // matters, and leaving the stamp on would file the fresh work out of
    // sight.
    archivedAt: null,
    workspace: req.workspace,
  }
  await writeRecord(record)
  return summarize(record)
}

/** Write an envelope down, atomically. Shared by `saveWorkspace` and the
 *  envelope patcher so there is one temp-file-and-rename in this file. */
async function writeRecord(record: FinSpaceWorkspaceRecord): Promise<void> {
  const path = workspacePath(record.id)
  const tmp = `${path}.tmp`
  await writeFile(tmp, JSON.stringify(record, null, 2), 'utf8')
  await rename(tmp, path)
}

/**
 * Change where a desk is filed, without reading or rewriting its body.
 *
 * `updatedAt` is deliberately NOT touched. It means "when this desk last
 * changed", the sidebar sorts by it, and dragging a row into a folder is not
 * a change to the desk — a move that shuffled the recency order would make
 * the list jump under the cursor that just dropped it.
 *
 * Returns null for a desk that is not there, which is what a listing racing a
 * delete looks like, and the caller refreshes rather than reporting an error.
 */
export async function fileWorkspace(
  id: unknown,
  filing: Partial<FinSpaceDeskFiling>,
): Promise<FinSpaceWorkspaceSummary | null> {
  if (!isStorableWorkspaceId(id)) return null
  const existing = await readRecord(id)
  if (!existing) return null
  const record: FinSpaceWorkspaceRecord = {
    ...existing,
    groupId: filing.groupId !== undefined ? filing.groupId : existing.groupId,
    archivedAt: filing.archivedAt !== undefined ? filing.archivedAt : existing.archivedAt,
  }
  await writeRecord(record)
  return summarize(record)
}

export async function deleteWorkspace(id: unknown): Promise<boolean> {
  if (!isStorableWorkspaceId(id)) return false
  try {
    await unlink(workspacePath(id))
    return true
  } catch {
    return false
  }
}
