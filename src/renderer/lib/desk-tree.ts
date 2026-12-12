// The shape of the desk library, as the sidebar draws it.
//
// Everything here is a PURE function over two flat listings — the desks main
// hands back and the groups main hands back — and nothing here touches React,
// the bridge, or the DOM. That is deliberate: the sidebar's hard parts are all
// questions about the tree ("does this folder survive the search", "what does
// archiving this take with it", "where can this move to"), and they are much
// easier to be sure about as functions with an answer than as JSX with a
// screenshot.
//
// The two listings are the ONLY source of truth. A group's parent link lives
// on the group; a desk's group link lives on the desk. Neither side is
// verified by main, so every walk below is defensive in the same two ways: a
// link that points at something absent is treated as no link at all (the row
// is promoted to the top level, where the user can see and re-file it), and
// every descent is cycle-guarded, because a hand-edited file must not be able
// to hang the renderer.

import type { FinSpaceDeskGroup, FinSpaceWorkspaceSummary } from '../../preload/api-types'

/** The listing row for one saved desk. Structural rather than imported by
 *  name, so the sidebar's tests can build one without the bridge. */
export type DeskRow = Pick<
  FinSpaceWorkspaceSummary,
  'id' | 'name' | 'updatedAt' | 'groupId' | 'archivedAt'
>

export type GroupRow = FinSpaceDeskGroup

/** How the rows inside a folder are ordered. Two options and no third: this
 *  is a list you scan, and every ordering past "when I last touched it" and
 *  "alphabetical" is one nobody can predict from the outside. */
export type DeskSort = 'recent' | 'name'

/**
 * What the sidebar shows instead of the tree.
 *
 * `folders` is the library as filed. `flat` ignores the folders entirely and
 * lists every desk in one column — which is what you want the moment you stop
 * knowing where you put something, and is also the whole library's answer to
 * "I have three folders and I only ever use one".
 */
export type DeskGrouping = 'folders' | 'flat'

/** One folder, with what is directly inside it and what is under it in total. */
export interface TreeGroup {
  group: GroupRow
  /** 0 at the top level. The row indents by this; nothing else reads it. */
  depth: number
  groups: TreeGroup[]
  desks: DeskRow[]
  /** Desks in this folder AND every folder beneath it. What the row's count
   *  shows, because a folder holding only sub-folders reading "0" is a folder
   *  that looks empty and is not. */
  total: number
}

export interface DeskTree {
  groups: TreeGroup[]
  /** Desks at the top level — never filed, or filed under a group that is not
   *  in this half of the library (deleted, or archived while the desk is not). */
  desks: DeskRow[]
  /** Every desk the tree holds. */
  total: number
}

/* ── Search ────────────────────────────────────────────────────────────── */

/**
 * Every whitespace-separated word of the query must appear somewhere in the
 * name. Word-wise rather than whole-string so "btc funding" finds "Funding vs
 * BTC basis" — a person typing two words is naming two things they remember,
 * not reciting a title in order.
 */
export function matchesQuery(name: string, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const haystack = name.toLowerCase()
  return words.every((word) => haystack.includes(word))
}

/* ── The tree ──────────────────────────────────────────────────────────── */

export interface BuildOptions {
  /** Which half of the library to build: the live tree, or the archive. One
   *  function for both, so the archive drawer cannot end up with its own idea
   *  of what nesting means. */
  archived?: boolean
  query?: string
  sort?: DeskSort
  grouping?: DeskGrouping
}

/**
 * The live (or archived) library, as a tree.
 *
 * SEARCH keeps a desk that matches, every folder on the way down to it, and —
 * when a FOLDER's own name matches — everything inside that folder without
 * further filtering. That last rule is what makes searching for a project name
 * work the way people expect: you typed the folder, you want the folder, not
 * the two desks in it that happen to repeat its name.
 */
export function buildDeskTree(
  groups: readonly GroupRow[],
  desks: readonly DeskRow[],
  options: BuildOptions = {},
): DeskTree {
  const { archived = false, query = '', sort = 'recent', grouping = 'folders' } = options
  const q = query.trim()

  const liveDesks = desks.filter((desk) => (desk.archivedAt !== null) === archived)

  // Flat mode skips the folders entirely rather than flattening them into one
  // pseudo-group: the point of the mode is that there is no hierarchy to read.
  if (grouping === 'flat') {
    const matching = liveDesks.filter((desk) => matchesQuery(desk.name, q))
    return { groups: [], desks: sortDesks(matching, sort), total: matching.length }
  }

  const inScope = groups.filter((group) => (group.archivedAt !== null) === archived)
  const byId = new Map(inScope.map((group) => [group.id, group]))

  // A parent outside this half of the library is not a parent here — an
  // archived folder whose parent is still live is a root of the archive, and a
  // live folder whose parent was deleted is a root of the tree. Promoting is
  // the only behaviour that leaves the row visible and therefore fixable.
  const parentOf = (group: GroupRow): string | null =>
    group.parentId !== null && byId.has(group.parentId) ? group.parentId : null

  const childGroups = new Map<string | null, GroupRow[]>()
  for (const group of inScope) {
    const key = parentOf(group)
    const bucket = childGroups.get(key)
    if (bucket) bucket.push(group)
    else childGroups.set(key, [group])
  }

  const childDesks = new Map<string | null, DeskRow[]>()
  for (const desk of liveDesks) {
    const key = desk.groupId !== null && byId.has(desk.groupId) ? desk.groupId : null
    const bucket = childDesks.get(key)
    if (bucket) bucket.push(desk)
    else childDesks.set(key, [desk])
  }

  // Cycle guard. Unreachable through the API — main refuses a move into a
  // group's own subtree — but this also reads a file a human can edit, and an
  // unguarded descent would spin the renderer rather than draw a wrong tree.
  const walked = new Set<string>()

  function build(parentId: string | null, depth: number): TreeGroup[] {
    return (childGroups.get(parentId) ?? [])
      .filter((group) => !walked.has(group.id))
      .map((group) => {
        walked.add(group.id)
        const nested = build(group.id, depth + 1)
        const own = childDesks.get(group.id) ?? []
        return {
          group,
          depth,
          groups: nested,
          desks: own,
          total: own.length + nested.reduce((sum, child) => sum + child.total, 0),
        }
      })
  }

  const roots = build(null, 0)
  const loose = childDesks.get(null) ?? []

  const shownGroups = q === '' ? roots : roots.map((node) => filterGroup(node, q)).filter(isGroup)
  const shownDesks = q === '' ? loose : loose.filter((desk) => matchesQuery(desk.name, q))

  const ordered = sortGroups(shownGroups, sort)
  return {
    groups: ordered,
    desks: sortDesks(shownDesks, sort),
    total: ordered.reduce((sum, node) => sum + node.total, 0) + shownDesks.length,
  }
}

function isGroup(node: TreeGroup | null): node is TreeGroup {
  return node !== null
}

/** One folder under a search. Returns null when neither it, nor anything
 *  under it, has anything to do with the query. */
function filterGroup(node: TreeGroup, query: string): TreeGroup | null {
  // The folder itself matched: it is shown whole. See buildDeskTree's note.
  if (matchesQuery(node.group.name, query)) return node

  const groups = node.groups.map((child) => filterGroup(child, query)).filter(isGroup)
  const desks = node.desks.filter((desk) => matchesQuery(desk.name, query))
  if (groups.length === 0 && desks.length === 0) return null

  return {
    ...node,
    groups,
    desks,
    total: desks.length + groups.reduce((sum, child) => sum + child.total, 0),
  }
}

export function sortDesks(desks: readonly DeskRow[], sort: DeskSort): DeskRow[] {
  if (sort === 'name') return [...desks].sort((a, b) => a.name.localeCompare(b.name))
  // Newest first, name breaking ties so two desks saved in the same second do
  // not swap places between renders.
  return [...desks].sort((a, b) => {
    if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1
    return a.name.localeCompare(b.name)
  })
}

/**
 * Folders in the same order their contents are in.
 *
 * Under 'recent' a folder sorts by the newest desk ANYWHERE inside it, so the
 * project you worked in this morning is at the top even though the desk you
 * touched is three levels down. A folder holding nothing sorts last rather
 * than first — an empty folder is not recent, it is just empty.
 */
export function sortGroups(nodes: readonly TreeGroup[], sort: DeskSort): TreeGroup[] {
  const sorted = [...nodes].sort((a, b) => {
    if (sort === 'name') return a.group.name.localeCompare(b.group.name)
    const left = newestIn(a)
    const right = newestIn(b)
    if (left !== right) return left < right ? 1 : -1
    return a.group.name.localeCompare(b.group.name)
  })
  return sorted.map((node) => ({
    ...node,
    groups: sortGroups(node.groups, sort),
    desks: sortDesks(node.desks, sort),
  }))
}

function newestIn(node: TreeGroup): string {
  let newest = ''
  for (const desk of node.desks) if (desk.updatedAt > newest) newest = desk.updatedAt
  for (const child of node.groups) {
    const nested = newestIn(child)
    if (nested > newest) newest = nested
  }
  return newest
}

/* ── Questions the controls ask ────────────────────────────────────────── */

/** A group and every group beneath it, cycle-guarded. The renderer's copy of
 *  main's `subtreeIds`: the confirm has to be able to SAY what archiving takes
 *  with it before the call that does it. */
export function subtreeGroupIds(groups: readonly GroupRow[], id: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const queue = [id]
  while (queue.length > 0) {
    const next = queue.shift() as string
    if (seen.has(next)) continue
    seen.add(next)
    out.push(next)
    for (const group of groups) if (group.parentId === next) queue.push(group.id)
  }
  return out
}

/** How many desks would go with a folder — its own and its sub-folders'. */
export function deskCountUnder(
  groups: readonly GroupRow[],
  desks: readonly DeskRow[],
  id: string,
): number {
  const ids = new Set(subtreeGroupIds(groups, id))
  return desks.filter((desk) => desk.groupId !== null && ids.has(desk.groupId)).length
}

/** One entry per live folder, labelled by its full path. What the "Move to"
 *  menu lists, and the reason two folders both called "Scratch" are still
 *  distinguishable from a flat menu. */
export interface GroupPath {
  id: string
  /** "Macro / Rates" — the whole path, joined. */
  label: string
  depth: number
}

export function groupPaths(groups: readonly GroupRow[]): GroupPath[] {
  const byId = new Map(groups.map((group) => [group.id, group]))

  function pathOf(group: GroupRow): string[] {
    const parts: string[] = []
    const seen = new Set<string>()
    let at: GroupRow | undefined = group
    while (at && !seen.has(at.id)) {
      seen.add(at.id)
      parts.unshift(at.name)
      at = at.parentId === null ? undefined : byId.get(at.parentId)
    }
    return parts
  }

  return groups
    .filter((group) => group.archivedAt === null)
    .map((group) => {
      const parts = pathOf(group)
      return { id: group.id, label: parts.join(' / '), depth: parts.length - 1 }
    })
    .sort((a, b) => a.label.localeCompare(b.label))
}

/**
 * Where a desk sits, for the row that is somewhere off screen.
 *
 * Used by the "reveal" path: the sidebar has to open every folder between the
 * root and a desk before that desk's row exists to scroll to.
 */
export function ancestorGroupIds(groups: readonly GroupRow[], groupId: string | null): string[] {
  const byId = new Map(groups.map((group) => [group.id, group]))
  const out: string[] = []
  const seen = new Set<string>()
  let at = groupId
  while (at !== null && !seen.has(at)) {
    seen.add(at)
    out.push(at)
    at = byId.get(at)?.parentId ?? null
  }
  return out
}
