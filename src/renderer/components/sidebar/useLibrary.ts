// The folders half of the library, and every mutation the sidebar can make to
// either half.
//
// WHY IT SITS HERE AND NOT IN THE SHELL. App.tsx already owns the DESK
// listing — that predates folders and feeds home as well as the rail. Folders
// are the sidebar's own concern, so they are listed here, and the two are
// stitched together by one rule: anything that can change a desk's envelope
// re-pulls the desk listing before it resolves. Archiving a folder stamps
// every desk beneath it in main; a sidebar that redrew its folders and left
// the desks as they were would show a project as archived with its contents
// still sitting in the live tree.
//
// Every mutator is best-effort in the same shape: it reports through `error`
// and refreshes, rather than throwing into a render. A bridge that is a
// version behind (no `groups` on it at all) degrades to a sidebar with no
// folders, which is exactly the rail this replaced.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { GroupRow } from '@/lib/desk-tree'

export interface Library {
  groups: GroupRow[]
  /** False until the first listing lands. A tree that says "no folders"
   *  before it has looked is telling the user something untrue. */
  loaded: boolean
  error: string | null
  refresh: () => Promise<void>
  /** Resolves to the new folder so the caller can open it and put the cursor
   *  in its name — a folder you have to find again to name is a folder that
   *  stays called "New group". */
  createGroup: (name: string, parentId: string | null) => Promise<GroupRow | null>
  renameGroup: (id: string, name: string) => Promise<void>
  /** Re-file a folder. Main refuses a move into the folder's own subtree; the
   *  refusal surfaces here as an error rather than as a vanished branch. */
  moveGroup: (id: string, parentId: string | null) => Promise<void>
  /** Archive or restore a folder AND everything under it — one call, so the
   *  folders and the desks in them can never end up half-archived. */
  archiveGroup: (id: string, archived: boolean) => Promise<void>
  /** Removes the folder. Its contents move up to its parent — see the store. */
  deleteGroup: (id: string) => Promise<void>
  fileDesk: (id: string, groupId: string | null) => Promise<void>
  archiveDesk: (id: string, archived: boolean) => Promise<void>
}

/** @param onDesksChanged the desk listing's own refresh. Called after anything
 *  that can restamp a desk envelope in main. */
export function useLibrary(onDesksChanged: () => Promise<void>): Library {
  const [groups, setGroups] = useState<GroupRow[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Nothing may setState after the rail is gone — the sidebar hides, and a
  // mutation in flight when it does would otherwise warn on every toggle.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    const api = window.api
    // An older preload has no `groups` on it. The sidebar keeps working — it
    // draws one flat list of desks — rather than failing to render at all.
    if (typeof api?.groups?.list !== 'function') {
      if (mounted.current) setLoaded(true)
      return
    }
    try {
      const listing = await api.groups.list()
      if (!mounted.current) return
      setGroups(listing)
      setLoaded(true)
    } catch {
      if (!mounted.current) return
      setGroups([])
      setLoaded(true)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  /**
   * The shape every mutator shares: run it, say so if it refused, then re-pull
   * whichever listings it could have moved.
   *
   * `desks` is opt-in rather than always-on because renaming a folder cannot
   * change a desk, and re-listing every saved workspace to find that out is a
   * directory read per keystroke-committed rename.
   */
  const run = useCallback(
    async (
      work: () => Promise<boolean>,
      complaint: string,
      alsoDesks: boolean,
    ): Promise<void> => {
      try {
        const ok = await work()
        if (mounted.current) setError(ok ? null : complaint)
      } catch {
        if (mounted.current) setError(complaint)
      }
      await refresh()
      if (alsoDesks) await onDesksChanged()
    },
    [onDesksChanged, refresh],
  )

  const createGroup = useCallback(
    async (name: string, parentId: string | null): Promise<GroupRow | null> => {
      const api = window.api
      if (typeof api?.groups?.create !== 'function') return null
      let made: GroupRow | null = null
      await run(
        async () => {
          made = await api.groups.create({ name, parentId })
          return made !== null
        },
        parentId === null ? 'could not make that group' : 'that group cannot nest any deeper',
        false,
      )
      return made
    },
    [run],
  )

  const renameGroup = useCallback(
    async (id: string, name: string): Promise<void> => {
      await run(
        async () => (await window.api?.groups?.update({ id, name })) !== null,
        'could not rename that group',
        false,
      )
    },
    [run],
  )

  const moveGroup = useCallback(
    async (id: string, parentId: string | null): Promise<void> => {
      await run(
        async () => (await window.api?.groups?.update({ id, parentId })) !== null,
        'a group cannot go inside itself',
        false,
      )
    },
    [run],
  )

  const archiveGroup = useCallback(
    async (id: string, archived: boolean): Promise<void> => {
      // Desks too: main stamps the whole subtree, and the two listings have to
      // arrive at the same answer or the tree shows a live desk sitting inside
      // an archived folder.
      await run(
        async () => {
          const touched = await window.api?.groups?.setArchived(id, archived)
          // Zero means main found no such group. Anything else means it did
          // the walk — including a folder whose only content is itself.
          return typeof touched === 'number' && touched > 0
        },
        archived ? 'could not archive that group' : 'could not restore that group',
        true,
      )
    },
    [run],
  )

  const deleteGroup = useCallback(
    async (id: string): Promise<void> => {
      await run(
        async () => (await window.api?.groups?.remove(id)) === true,
        'could not remove that group',
        true,
      )
    },
    [run],
  )

  const fileDesk = useCallback(
    async (id: string, groupId: string | null): Promise<void> => {
      await run(
        async () => (await window.api?.workspaces?.setGroup(id, groupId)) !== null,
        'could not move that desk',
        true,
      )
    },
    [run],
  )

  const archiveDesk = useCallback(
    async (id: string, archived: boolean): Promise<void> => {
      await run(
        async () => (await window.api?.workspaces?.setArchived(id, archived)) !== null,
        archived ? 'could not archive that desk' : 'could not restore that desk',
        true,
      )
    },
    [run],
  )

  return {
    groups,
    loaded,
    error,
    refresh,
    createGroup,
    renameGroup,
    moveGroup,
    archiveGroup,
    deleteGroup,
    fileDesk,
    archiveDesk,
  }
}
