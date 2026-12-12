import { app } from 'electron'
import { readFile, writeFile, mkdir, rename } from 'fs/promises'
import { existsSync } from 'fs'
import { join } from 'path'
import { getLogger } from './logger'
import { fileWorkspace, listWorkspaces } from './workspace-store'
import type {
  FinSpaceCreateGroupRequest,
  FinSpaceDeskGroup,
  FinSpaceUpdateGroupRequest,
} from '../../preload/api-types'

/**
 * The library's folders — one small JSON array at userData/desk-groups.json.
 *
 * WHY A SEPARATE FILE. A group is not a desk: it has no layout, no context and
 * no window, and it exists whether or not anything is filed under it. Folding
 * it into the workspaces directory would mean either a desk file that is not a
 * desk, or a folder that only exists while something is in it — and a folder
 * that vanishes when you empty it is a folder you cannot fill.
 *
 * WHAT LIVES WHERE. The group owns its own identity and its parent link. A
 * desk owns which group it is in (`groupId` on its envelope). Neither owns the
 * other's half, so nothing here has to be kept in step with a desk file — and
 * a desk pointing at a group that no longer exists is a recoverable state the
 * renderer draws at the top level, not a corruption.
 *
 * ARCHIVING is a subtree operation and lives here for that reason: archiving a
 * group has to stamp every group and every desk beneath it in one pass, and
 * splitting that across two callers is how half a tree ends up archived.
 */

const logger = getLogger('group-store')

/** How deep a group may be nested. Not a storage limit — a legibility one: a
 *  sidebar 240px wide runs out of horizontal room to indent long before this,
 *  and a tree nobody can read is not filing. */
export const MAX_GROUP_DEPTH = 6

/** Names are human text, bounded so a pathological value cannot blow out the
 *  row it is drawn in. Empty falls back rather than being refused — a folder
 *  the user made by pressing enter on a blank field should still appear. */
export function normalizeGroupName(name: unknown): string {
  const s = typeof name === 'string' ? name.trim() : ''
  if (!s) return 'New group'
  return s.length > 80 ? s.slice(0, 80) : s
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

/** Parse one row we wrote earlier. Anything that no longer looks like a group
 *  is dropped, so a hand-edited file costs one folder rather than the tree. */
export function parseGroup(raw: unknown): FinSpaceDeskGroup | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = optionalString(r.id)
  if (id === null || id.length > 64) return null
  if (typeof r.createdAt !== 'string') return null
  return {
    id,
    name: normalizeGroupName(r.name),
    // A group cannot be its own parent. That is unreachable through the API,
    // which refuses it, but it IS reachable through a text editor — and it is
    // the one cycle a reader would loop on forever.
    parentId: optionalString(r.parentId) === id ? null : optionalString(r.parentId),
    createdAt: r.createdAt,
    archivedAt: optionalString(r.archivedAt),
  }
}

/**
 * Every group in the subtree rooted at `id`, `id` itself first.
 *
 * Iterative and seen-guarded rather than recursive: the API refuses to make a
 * cycle, but this also reads a file a human may have edited, and a walk that
 * trusted the data would hang the main process instead of drawing a wrong
 * tree. Exported because the renderer needs the same answer for "what does
 * archiving this take with it" before it asks.
 */
export function subtreeIds(groups: readonly FinSpaceDeskGroup[], id: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const queue = [id]
  while (queue.length > 0) {
    const next = queue.shift() as string
    if (seen.has(next)) continue
    seen.add(next)
    out.push(next)
    for (const group of groups) {
      if (group.parentId === next) queue.push(group.id)
    }
  }
  return out
}

/** How deep a group sits, counting from 0 at the top level. Cycle-guarded for
 *  the same reason `subtreeIds` is. */
export function depthOf(groups: readonly FinSpaceDeskGroup[], id: string | null): number {
  let depth = 0
  let at = id
  const seen = new Set<string>()
  while (at !== null && !seen.has(at)) {
    seen.add(at)
    const parent = groups.find((group) => group.id === at)
    if (!parent) break
    depth += 1
    at = parent.parentId
  }
  return depth
}

/**
 * Whether `parentId` is a legal home for `id`.
 *
 * Two refusals. Moving a group into its own subtree would detach that whole
 * branch from the root — the tree walk would never reach it and the user's
 * desks would be gone from every list without a single file being deleted.
 * And a move that would push a group's own children past MAX_GROUP_DEPTH is
 * refused whole rather than half-applied.
 */
export function canReparent(
  groups: readonly FinSpaceDeskGroup[],
  id: string,
  parentId: string | null,
): boolean {
  if (parentId === null) return true
  if (parentId === id) return false
  if (subtreeIds(groups, id).includes(parentId)) return false

  // The deepest leaf under `id`, measured relative to `id`, plus where `id`
  // would land. `depthOf(parentId)` is 0-based over its own ancestors, so the
  // group itself lands one below that.
  const moved = subtreeIds(groups, id)
  const relative = Math.max(...moved.map((each) => depthOf(groups, each) - depthOf(groups, id)))
  return depthOf(groups, parentId) + 1 + relative < MAX_GROUP_DEPTH
}

function groupsPath(): string {
  return join(app.getPath('userData'), 'desk-groups.json')
}

async function readAll(): Promise<FinSpaceDeskGroup[]> {
  const path = groupsPath()
  if (!existsSync(path)) return []
  try {
    const raw: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (!Array.isArray(raw)) return []
    const parsed = raw.map(parseGroup).filter((group): group is FinSpaceDeskGroup => group !== null)
    // A parent that is not in the file is not a parent. Rather than hide the
    // folder, promote it: the user sees it at the top level and can re-file it,
    // which is the only failure mode here that leaves them any way out.
    const present = new Set(parsed.map((group) => group.id))
    return parsed.map((group) =>
      group.parentId !== null && !present.has(group.parentId)
        ? { ...group, parentId: null }
        : group,
    )
  } catch (err) {
    logger.warn(`unreadable desk-groups.json, starting fresh: ${err}`)
    return []
  }
}

async function writeAll(groups: readonly FinSpaceDeskGroup[]): Promise<void> {
  const path = groupsPath()
  await mkdir(join(path, '..'), { recursive: true })
  const tmp = `${path}.tmp`
  await writeFile(tmp, JSON.stringify(groups, null, 2), 'utf8')
  await rename(tmp, path)
}

/** Oldest first, so a new folder lands at the bottom of its parent rather than
 *  displacing the ones already there. The renderer re-sorts by whatever the
 *  user picked; this is only the order on disk. */
export function sortGroups(groups: readonly FinSpaceDeskGroup[]): FinSpaceDeskGroup[] {
  return [...groups].sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1
    return a.name.localeCompare(b.name)
  })
}

export async function listGroups(): Promise<FinSpaceDeskGroup[]> {
  return sortGroups(await readAll())
}

/**
 * `now` is injected for the same reason the workspace store injects it: two
 * groups made in the same millisecond would otherwise collide on id, and the
 * tests need to be able to say when "now" is.
 */
export async function createGroup(
  req: FinSpaceCreateGroupRequest,
  now: () => string = () => new Date().toISOString(),
): Promise<FinSpaceDeskGroup | null> {
  const groups = await readAll()
  const parentId = optionalString(req?.parentId)

  // A parent that is not there, or is already as deep as folders go, is a
  // refusal rather than a silent demotion to the top level: the user asked for
  // a folder INSIDE something, and quietly making it somewhere else is worse
  // than saying no.
  if (parentId !== null) {
    if (!groups.some((group) => group.id === parentId)) return null
    if (depthOf(groups, parentId) + 1 >= MAX_GROUP_DEPTH) return null
  }

  const stamp = now()
  let id = `grp_${stamp}`
  // Same millisecond, second folder. Rare, and cheap to rule out entirely.
  for (let n = 2; groups.some((group) => group.id === id); n += 1) id = `grp_${stamp}_${n}`

  const group: FinSpaceDeskGroup = {
    id,
    name: normalizeGroupName(req?.name),
    parentId,
    createdAt: stamp,
    archivedAt: null,
  }
  await writeAll([...groups, group])
  return group
}

/** Rename, re-parent, or both. Returns null for a group that is not there or
 *  a move the tree refuses — see `canReparent`. */
export async function updateGroup(
  req: FinSpaceUpdateGroupRequest,
): Promise<FinSpaceDeskGroup | null> {
  const groups = await readAll()
  const existing = groups.find((group) => group.id === req?.id)
  if (!existing) return null

  const parentId = req.parentId !== undefined ? optionalString(req.parentId) : existing.parentId
  if (parentId !== existing.parentId) {
    if (parentId !== null && !groups.some((group) => group.id === parentId)) return null
    if (!canReparent(groups, existing.id, parentId)) return null
  }

  const next: FinSpaceDeskGroup = {
    ...existing,
    name: req.name !== undefined ? normalizeGroupName(req.name) : existing.name,
    parentId,
  }
  await writeAll(groups.map((group) => (group.id === next.id ? next : group)))
  return next
}

/**
 * Archive or restore a group and everything under it, in one pass.
 *
 * The subtree is stamped whole — every nested group, and every desk filed in
 * any of them. Restoring is the same walk with a null stamp, which means
 * restoring a group brings its contents back with it; a desk the user
 * archived on its own beforehand comes back too, and that is the intended
 * reading of "restore this project", not a bug to guard against.
 *
 * Returns how many things it touched, so the caller can say "3 desks and 2
 * groups" rather than "done".
 */
export async function setGroupArchived(id: unknown, archived: boolean): Promise<number> {
  const groups = await readAll()
  if (typeof id !== 'string' || !groups.some((group) => group.id === id)) return 0

  const stamp = archived ? new Date().toISOString() : null
  const ids = new Set(subtreeIds(groups, id))

  await writeAll(
    groups.map((group) => (ids.has(group.id) ? { ...group, archivedAt: stamp } : group)),
  )

  // Then the desks. Envelope-only writes, so this stays cheap even for a
  // project holding a lot of desks — no body is read or rewritten.
  let touched = ids.size
  for (const desk of await listWorkspaces()) {
    if (desk.groupId === null || !ids.has(desk.groupId)) continue
    if ((desk.archivedAt !== null) === archived) continue
    if (await fileWorkspace(desk.id, { archivedAt: stamp })) touched += 1
  }
  return touched
}

/**
 * Remove the folder, keep the contents.
 *
 * Sub-groups and desks move up to the deleted group's parent. This is the
 * whole safety story for the control: a folder is filing, so removing one can
 * only ever change where work is, never whether it exists. The one path that
 * takes a desk away is still `deleteWorkspace`, one desk at a time.
 */
export async function deleteGroup(id: unknown): Promise<boolean> {
  const groups = await readAll()
  const doomed = groups.find((group) => group.id === id)
  if (!doomed) return false

  await writeAll(
    groups
      .filter((group) => group.id !== doomed.id)
      .map((group) =>
        group.parentId === doomed.id ? { ...group, parentId: doomed.parentId } : group,
      ),
  )

  for (const desk of await listWorkspaces()) {
    if (desk.groupId === doomed.id) await fileWorkspace(desk.id, { groupId: doomed.parentId })
  }
  return true
}
