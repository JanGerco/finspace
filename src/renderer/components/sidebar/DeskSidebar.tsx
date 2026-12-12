// The library rail — every desk the user has built, filed the way they filed
// it.
//
// WHAT THIS REPLACED. A flat column of saved desks, newest first, with no way
// to find one except reading down it. That is a fine list for five desks and
// useless for fifty, which is the number a tool you use every morning reaches
// within a month. So the rail became a LIBRARY: folders that nest, a search
// that reaches into them, and an archive for the desks that are finished
// without being wrong.
//
// THREE RULES HOLD THE WHOLE THING TOGETHER.
//
// A folder is filing and nothing else. It owns no layout, no context, no
// window. That is why deleting one keeps its contents (they move up to its
// parent) and archiving one is reversible in a single gesture — neither
// control can be the one that loses somebody's work.
//
// The tree is DERIVED, never stored. Two flat listings come off the bridge and
// `lib/desk-tree` turns them into a shape; nothing in this file knows how
// nesting, searching or counting works, which is why all of that is tested
// without rendering anything.
//
// One row means one thing. A desk row opens a desk. A folder row opens a
// folder. Everything else on either row — the menu, the drag, the confirm —
// is a sibling of the button rather than a child of it, because a control that
// must not open the desk cannot live inside the control that does.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent, JSX } from 'react'
import { Menu } from '@/components/ui/Menu'
import type { MenuOption } from '@/components/ui/Menu'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { formatRelativeTime } from '@/lib/relative-time'
import { cn } from '@/lib/cn'
import {
  ancestorGroupIds,
  buildDeskTree,
  deskCountUnder,
  groupPaths,
  subtreeGroupIds,
} from '@/lib/desk-tree'
import type { DeskGrouping, DeskRow, DeskSort, DeskTree, GroupRow, TreeGroup } from '@/lib/desk-tree'
import { useLibrary } from './useLibrary'

/** What the sidebar needs from the desk listing the shell owns. Declared here
 *  rather than imported from App so the rail can be rendered — and tested —
 *  without the shell, and so a change to either side is a compile error rather
 *  than a silent drift. */
export interface SavedDesks {
  rows: readonly DeskRow[]
  loaded: boolean
  error: string | null
  /** The desk being read off disk right now, if any. */
  busyId: string | null
  /** The desk whose name the model is still writing. Presentation only. */
  titlingId: string | null
  /** Re-pull the listing. The sidebar calls this after anything that restamps
   *  a desk envelope in main. */
  refresh: () => Promise<void>
  remove: (ids: readonly string[]) => Promise<void>
  rename: (id: string, name: string) => Promise<void>
}

export interface DeskSidebarProps {
  saved: SavedDesks
  /** The rail's width, in px, from the shell.
   *
   *  On the nav ITSELF rather than on a wrapper around it. Wrapped, the nav
   *  was a flex item with no width of its own, so it sized to its content —
   *  and its content included a search field asking for 100% of a container
   *  that was asking the content how wide to be. The field won, the rail grew
   *  past the wrapper, and every row ran out under the desk beside it. */
  width: number
  /** Opening goes through the shell rather than through the listing's own
   *  open, so a rail row and a home card cannot end up meaning different
   *  things. */
  onOpen: (id: string) => void
  /** Narrow width, for when the rail is a strip rather than a column. */
  stripWidth: number
  /** Collapsed means the STRIP, not gone. See the strip's own comment. */
  collapsed: boolean
  onCollapse: (collapsed: boolean) => void
  /** Where the shell can go. The rail carries this because the rail is the
   *  window's left edge now — the sigil, the name and the way between the two
   *  surfaces all used to sit in a bar above it, which meant the one column
   *  that is always on screen had no identity and the window had two competing
   *  left-hand corners. */
  nav: readonly RailNavItem[]
  /** Verbs the shell contributes at the foot — the saves, which belong to the
   *  desk surface only. Passed in rather than built here: the library does not
   *  know what saving means and should not have to. They are rows when the
   *  rail is open and icons when it is a strip, from this one declaration, so
   *  the two states cannot offer different things. */
  actions?: readonly RailAction[]
}

/** One place the shell can be. */
export interface RailNavItem {
  id: string
  label: string
  icon: JSX.Element
  active: boolean
  onSelect: () => void
}

/** One verb the shell contributes to the rail's foot. */
export interface RailAction {
  id: string
  label: string
  title: string
  icon: JSX.Element
  onSelect: () => void
  disabled?: boolean
  /** Drawn as the primary of the pair — heavier, and first. */
  primary?: boolean
}

/* ── What the user picked, remembered ───────────────────────────────────── */

const SORT_KEY = 'finspace.sidebar.sort'
const GROUPING_KEY = 'finspace.sidebar.grouping'
const COLLAPSED_KEY = 'finspace.sidebar.collapsed'

/** localStorage, wrapped so a private-mode window or a full quota is a
 *  sidebar that forgets rather than a sidebar that throws on mount. */
function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* private mode, or quota — forgetting is an acceptable failure here */
  }
}

/** COLLAPSED rather than expanded, so a folder the user has never touched is
 *  open: a new folder must not hide the desks that were just filed into it. */
function readShutGroups(): Set<string> {
  const raw = readStored(COLLAPSED_KEY)
  if (raw === null) return new Set()
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? new Set(parsed.filter((v) => typeof v === 'string')) : new Set()
  } catch {
    return new Set()
  }
}

const SORT_OPTIONS: readonly MenuOption<DeskSort>[] = [
  { value: 'recent', label: 'Last saved', hint: 'newest first' },
  { value: 'name', label: 'Name', hint: 'A to Z' },
]

const GROUPING_OPTIONS: readonly MenuOption<DeskGrouping>[] = [
  { value: 'folders', label: 'Folders', hint: 'as you filed them' },
  { value: 'flat', label: 'Every desk', hint: 'one flat list' },
]

/* ── Icons ──────────────────────────────────────────────────────────────────
   Drawn, not typeset. The first pass used ⇅ and ▤ as characters, and a
   character the fallback font does not carry renders as an empty box — on the
   two controls that are the whole answer to "how do I group these". SVG has no
   such failure mode, and at 12px a stroke reads better than a glyph anyway. */

function SortIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden focusable="false">
      {/* Three rules, shortening downward: a list, in an order. */}
      <path d="M1.5 3h9M1.5 6h6M1.5 9h3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  )
}

function FolderIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden focusable="false">
      <path
        d="M1.5 3.5A1 1 0 0 1 2.5 2.5h2l1 1.2h3.9a1 1 0 0 1 1 1v3.8a1 1 0 0 1-1 1h-6.9a1 1 0 0 1-1-1z"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function NewGroupIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden focusable="false">
      {/* The folder above, with the plus that makes one. Same mark as the
          grouping control on purpose — this is how you get another of those. */}
      <path
        d="M1.5 3.5A1 1 0 0 1 2.5 2.5h2l1 1.2h2.4"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      <path
        d="M1.5 3.5v5a1 1 0 0 0 1 1h4"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      <path d="M9 5v5M6.5 7.5h5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  )
}

/** The window's mark. A flat gold square, no gradient and no glow — the same
 *  sigil the bar above used to carry, now at the top of the one column that is
 *  always on screen. */
function Sigil(): JSX.Element {
  return <span className="lib-sigil" aria-hidden />
}

/** The panel mark the rail toggles are drawn with everywhere: an outlined
 *  window with one column filled. Filled means the column is there. */
function PanelIcon({ open }: { open: boolean }): JSX.Element {
  return <span className="rail-toggle-mark" data-open={open} data-side="left" aria-hidden />
}

function SearchIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 14 14" width="14" height="14" fill="none" aria-hidden focusable="false">
      <circle cx="6" cy="6" r="4" stroke="currentColor" strokeWidth="1.2" />
      <path d="M9 9l3.5 3.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  )
}

/* ── The rail ───────────────────────────────────────────────────────────── */

export function DeskSidebar({
  saved,
  onOpen,
  width,
  stripWidth,
  collapsed,
  onCollapse,
  nav,
  actions = [],
}: DeskSidebarProps): JSX.Element {
  const library = useLibrary(saved.refresh)

  // The active row is whichever saved desk IS the one on screen. Derived from
  // the workspace's own id rather than tracked as a selection, so the rail
  // cannot drift out of step with the grid.
  const activeId = useWorkspaceStore((st) => st.workspace.id)

  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<DeskSort>(() =>
    readStored(SORT_KEY) === 'name' ? 'name' : 'recent',
  )
  const [grouping, setGrouping] = useState<DeskGrouping>(() =>
    readStored(GROUPING_KEY) === 'flat' ? 'flat' : 'folders',
  )
  const [shutGroups, setShutGroups] = useState<Set<string>>(readShutGroups)

  /** The folder being renamed, or the one just created and not yet named. */
  const [renamingGroup, setRenamingGroup] = useState<string | null>(null)

  // Pressing search on the STRIP has to open the rail and land in the field.
  // Two steps, one gesture: the flag survives the re-render that draws the
  // field, and the effect below spends it.
  const searchField = useRef<HTMLInputElement>(null)
  const [wantSearch, setWantSearch] = useState(false)
  useEffect(() => {
    if (!wantSearch || collapsed) return
    setWantSearch(false)
    searchField.current?.focus()
  }, [wantSearch, collapsed])

  const toggleGroup = useCallback((id: string): void => {
    setShutGroups((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      writeStored(COLLAPSED_KEY, JSON.stringify([...next]))
      return next
    })
  }, [])

  const openGroups = useCallback((ids: readonly string[]): void => {
    setShutGroups((current) => {
      if (!ids.some((id) => current.has(id))) return current
      const next = new Set(current)
      for (const id of ids) next.delete(id)
      writeStored(COLLAPSED_KEY, JSON.stringify([...next]))
      return next
    })
  }, [])

  // A desk you just opened, sitting inside a folder you had collapsed, is a
  // rail that says nothing is selected. Open the way down to it — once per
  // desk, and never in the other direction: this reveals, it does not tidy.
  const revealed = useRef<string | null>(null)
  useEffect(() => {
    if (revealed.current === activeId) return
    const row = saved.rows.find((each) => each.id === activeId)
    if (!row) return
    revealed.current = activeId
    openGroups(ancestorGroupIds(library.groups, row.groupId))
  }, [activeId, saved.rows, library.groups, openGroups])

  const tree = useMemo(
    () => buildDeskTree(library.groups, saved.rows, { query, sort, grouping }),
    [library.groups, saved.rows, query, sort, grouping],
  )

  const archive = useMemo(
    () => buildDeskTree(library.groups, saved.rows, { archived: true, sort }),
    [library.groups, saved.rows, sort],
  )

  const live = saved.rows.filter((row) => row.archivedAt === null).length
  const searching = query.trim() !== ''

  /** Every live folder, path-labelled — what both "Move to" menus list. */
  const moveTargets = useMemo(() => groupPaths(library.groups), [library.groups])

  async function addGroup(parentId: string | null): Promise<void> {
    const made = await library.createGroup('New group', parentId)
    if (!made) return
    // Made, opened, and waiting for its name. A folder you have to go and find
    // again in order to name it is a folder that stays called "New group".
    if (parentId !== null) openGroups([parentId])
    setRenamingGroup(made.id)
  }

  const context: RowContext = {
    activeId,
    busyId: saved.busyId,
    titlingId: saved.titlingId,
    shutGroups,
    renamingGroup,
    moveTargets,
    groups: library.groups,
    desks: saved.rows,
    onToggleGroup: toggleGroup,
    onOpen,
    onRenameDesk: saved.rename,
    onDeleteDesk: (id) => saved.remove([id]),
    onArchiveDesk: library.archiveDesk,
    onFileDesk: library.fileDesk,
    onStartRenameGroup: setRenamingGroup,
    onRenameGroup: async (id, name) => {
      setRenamingGroup(null)
      await library.renameGroup(id, name)
    },
    onCancelRenameGroup: () => setRenamingGroup(null),
    onAddSubgroup: (id) => void addGroup(id),
    onArchiveGroup: library.archiveGroup,
    onDeleteGroup: library.deleteGroup,
    onMoveGroup: library.moveGroup,
  }

  // ── The strip ──────────────────────────────────────────────────────────
  // Collapsed does not mean gone. A column that vanishes takes the app's name,
  // its navigation and every quick action with it, and leaves an edge with
  // nothing on it — which is how somebody concludes they broke the window
  // rather than that they narrowed it. So the rail always occupies the left
  // edge; what changes is whether it is a column or a strip.
  //
  // The strip carries exactly the things that are worth a click without
  // reading: the mark that expands it, where you can go, the search, a new
  // folder, and the shell's own verbs. Everything that needs a LABEL to make
  // sense stays in the column.
  if (collapsed) {
    return (
      <nav
        className="lib lib-strip"
        style={{ width: stripWidth }}
        aria-label="Desk library"
        data-testid="lib-strip"
      >
        <div className="lib-head drag-region">
          {/* The sigil IS the expand control, the way the wordmark below it
              is not: one 22px target in a 44px strip leaves the rest of the
              header draggable, which is the only way to move the window from
              this edge. */}
          <button
            type="button"
            className="lib-strip-btn lib-strip-sigil"
            aria-label="Show the desk library"
            aria-pressed={false}
            title="Show the desk library"
            onClick={() => onCollapse(false)}
            data-testid="rail-expand"
          >
            <Sigil />
            <span className="lib-strip-sigil-swap" aria-hidden>
              <PanelIcon open={false} />
            </span>
          </button>
        </div>

        <div className="lib-strip-group">
          {nav.map((item) => (
            <button
              key={item.id}
              type="button"
              className="lib-strip-btn"
              data-active={item.active}
              aria-current={item.active}
              aria-label={item.label}
              title={item.label}
              onClick={item.onSelect}
              data-testid={'rail-nav-' + item.id}
            >
              {item.icon}
            </button>
          ))}
        </div>

        <div className="lib-strip-rule" aria-hidden />

        <div className="lib-strip-group">
          <button
            type="button"
            className="lib-strip-btn"
            aria-label="Find a desk"
            title="Find a desk"
            onClick={() => {
              setWantSearch(true)
              onCollapse(false)
            }}
            data-testid="rail-search"
          >
            <SearchIcon />
          </button>

          <button
            type="button"
            className="lib-strip-btn"
            aria-label="New group"
            title="New group — a folder to file desks into"
            onClick={() => {
              onCollapse(false)
              void addGroup(null)
            }}
            data-testid="rail-new-group"
          >
            <NewGroupIcon />
          </button>
        </div>

        <div className="flex-1" />

        {/* The count, so a strip still says how much is behind it. */}
        <button
          type="button"
          className="lib-strip-count"
          title={live + ' saved desk' + (live === 1 ? '' : 's') + ' — show the library'}
          aria-label={'Show the library — ' + live + ' saved desks'}
          onClick={() => onCollapse(false)}
          data-testid="rail-count"
        >
          {saved.loaded ? live : '—'}
        </button>

        {actions.length > 0 ? <div className="lib-strip-rule" aria-hidden /> : null}

        <div className="lib-strip-group lib-strip-foot">
          {actions.map((action) => (
            <button
              key={action.id}
              type="button"
              className="lib-strip-btn"
              data-primary={action.primary}
              disabled={action.disabled}
              aria-label={action.label}
              title={action.title}
              onClick={action.onSelect}
              data-testid={'rail-action-' + action.id}
            >
              {action.icon}
            </button>
          ))}
        </div>
      </nav>
    )
  }

  return (
    <nav
      className="lib"
      style={{ width }}
      aria-label="Desk library"
      data-testid="desk-sidebar"
    >
      {/* ── The window's own header ──────────────────────────────────────
          The mark, the name and the way to narrow this column. It sat in a bar
          across the top before, which gave the window two left-hand corners —
          one with the identity in it and one with the list — and left the
          column that is always on screen anonymous. */}
      <div className="lib-head drag-region">
        <Sigil />
        <span className="t-wordmark text-[rgb(var(--fg))]">FinSpace</span>
        <div className="flex-1" />
        <button
          type="button"
          className="lib-icon-btn"
          aria-pressed
          aria-label="Hide the desk library"
          title="Narrow the library to a strip"
          onClick={() => onCollapse(true)}
          data-testid="rail-toggle"
        >
          <PanelIcon open />
        </button>
      </div>

      {/* Where the shell can go. Rows rather than one button that swaps its
          own label: two places, both named, and the one you are on marked —
          a control that reads "Desk" while you are on the desk is a control
          nobody can predict. */}
      <div className="lib-nav">
        {nav.map((item) => (
          <button
            key={item.id}
            type="button"
            className="lib-nav-row"
            data-active={item.active}
            aria-current={item.active}
            title={item.label}
            onClick={item.onSelect}
            data-testid={'rail-nav-' + item.id}
          >
            <span className="lib-nav-icon" aria-hidden>
              {item.icon}
            </span>
            <span className="lib-nav-label">{item.label}</span>
          </button>
        ))}
      </div>

      <div className="rail-section">
        <span className="t-label">Desks</span>

        {/* Beside the label rather than at the far end: it changes width as
            you search — "12" becomes "3 of 12" — and at the end of the row
            that width change slides every control sideways under the cursor
            about to click one. */}
        <span className="t-hint" data-testid="lib-count">
          {!saved.loaded ? '—' : searching ? tree.total + ' of ' + live : live}
        </span>

        <div className="flex-1" />

        {/* Three controls in a 240px band, so they share one tight cluster
            rather than the band's 8px rhythm — at that gap the last of them
            was the thing that pushed the rail past its own edge. */}
        <div className="lib-head-acts">
          <Menu
            label="Order the desks"
            title="What order the desks are in"
            options={SORT_OPTIONS}
            value={sort}
            onSelect={(next) => {
              setSort(next)
              writeStored(SORT_KEY, next)
            }}
            className="lib-icon-btn"
            align="end"
            testId="lib-sort"
          >
            <SortIcon />
          </Menu>

          <Menu
            label="How the desks are grouped"
            title="Show the folders, or every desk in one list"
            options={GROUPING_OPTIONS}
            value={grouping}
            onSelect={(next) => {
              setGrouping(next)
              writeStored(GROUPING_KEY, next)
            }}
            className="lib-icon-btn"
            align="end"
            testId="lib-grouping"
          >
            <FolderIcon />
          </Menu>

          <button
            type="button"
            className="lib-icon-btn"
            title="New group — a folder to file desks into"
            aria-label="New group"
            onClick={() => void addGroup(null)}
            data-testid="lib-new-group"
          >
            <NewGroupIcon />
          </button>
        </div>
      </div>

      <div className="lib-search">
        <input
          ref={searchField}
          className="field"
          placeholder="find a desk"
          aria-label="Find a desk"
          spellCheck={false}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // The one gesture everybody expects. Stopped here so it does not
            // also close whatever the rail is sitting in front of.
            if (e.key === 'Escape' && query !== '') {
              e.preventDefault()
              e.stopPropagation()
              setQuery('')
            }
          }}
          data-testid="lib-search"
        />
        {searching ? (
          <button
            type="button"
            className="lib-search-clear"
            aria-label="Clear the search"
            title="Clear the search"
            onClick={() => setQuery('')}
            data-testid="lib-search-clear"
          >
            <span aria-hidden>×</span>
          </button>
        ) : null}
      </div>

      <div
        className="lib-tree"
        // Dropping on the empty space below the tree files a desk at the top
        // level. Without it, taking a desk OUT of a folder means finding the
        // menu — the reverse of the gesture that put it in.
        onDragOver={(e) => allowDeskDrop(e)}
        onDrop={(e) => {
          const id = readDrag(e, 'desk')
          if (id) void library.fileDesk(id, null)
        }}
        data-testid="lib-tree"
      >
        {!saved.loaded ? null : tree.total === 0 && tree.groups.length === 0 ? (
          <p className="lib-empty t-hint" data-testid="lib-empty">
            {searching ? (
              <>
                nothing matches that.{' '}
                <button
                  type="button"
                  className="lib-inline-btn"
                  onClick={() => setQuery('')}
                  data-testid="lib-empty-clear"
                >
                  clear
                </button>
              </>
            ) : (
              'no saved desks yet — build one, then save it'
            )}
          </p>
        ) : null}

        {tree.groups.map((node) => (
          <GroupBranch key={node.group.id} node={node} ctx={context} />
        ))}

        {tree.desks.map((row) => (
          <DeskLine key={row.id} row={row} depth={0} ctx={context} />
        ))}

        {/* Grouping is the one thing in this rail nobody discovers by looking
            at it: with no folders on screen, nothing suggests a desk could go
            in one. So the rail says it out loud — once, and only until the
            first folder exists. */}
        {library.loaded && library.groups.length === 0 && !searching && saved.rows.length > 0 ? (
          <p className="lib-hint t-hint" data-testid="lib-group-hint">
            <button
              type="button"
              className="lib-inline-btn"
              onClick={() => void addGroup(null)}
              data-testid="lib-hint-new-group"
            >
              new group
            </button>
            {' — then drag desks into it, or file one from its ··· menu'}
          </p>
        ) : null}
      </div>

      {saved.error ?? library.error ? (
        <p className="lib-error t-hint" role="alert" data-testid="lib-error">
          {saved.error ?? library.error}
        </p>
      ) : null}

      <ArchiveDrawer
        tree={archive}
        ctx={context}
        count={saved.rows.filter((row) => row.archivedAt !== null).length}
      />

      {/* The shell's verbs, from the SAME declaration the strip draws as
          icons. One list, two renderings — so the strip cannot end up
          offering something the column does not, or the other way round. */}
      {actions.length > 0 ? (
        <div className="lib-foot">
          {actions.map((action) => (
            <button
              key={action.id}
              type="button"
              className={cn('btn w-full justify-center', action.primary && 'btn-accent')}
              disabled={action.disabled}
              title={action.title}
              onClick={action.onSelect}
              data-testid={'rail-action-' + action.id}
            >
              {action.label}
            </button>
          ))}
        </div>
      ) : null}
    </nav>
  )
}

/* ── What a row needs ───────────────────────────────────────────────────────
   One object rather than fifteen props threaded through three levels of tree.
   Rows are leaves of a recursive render; passing this down is what keeps the
   recursion readable.                                                       */

interface RowContext {
  activeId: string
  busyId: string | null
  titlingId: string | null
  shutGroups: ReadonlySet<string>
  renamingGroup: string | null
  moveTargets: readonly { id: string; label: string }[]
  /** The FULL listings, unfiltered. The confirms count against these rather
   *  than against the tree on screen: a search that hides half a folder must
   *  not make "archive this" understate what it is about to take. */
  groups: readonly GroupRow[]
  desks: readonly DeskRow[]
  onToggleGroup: (id: string) => void
  onOpen: (id: string) => void
  onRenameDesk: (id: string, name: string) => Promise<void>
  onDeleteDesk: (id: string) => Promise<void>
  onArchiveDesk: (id: string, archived: boolean) => Promise<void>
  onFileDesk: (id: string, groupId: string | null) => Promise<void>
  onStartRenameGroup: (id: string) => void
  onRenameGroup: (id: string, name: string) => Promise<void>
  onCancelRenameGroup: () => void
  onAddSubgroup: (id: string) => void
  onArchiveGroup: (id: string, archived: boolean) => Promise<void>
  onDeleteGroup: (id: string) => Promise<void>
  onMoveGroup: (id: string, parentId: string | null) => Promise<void>
}

/* ── Dragging ───────────────────────────────────────────────────────────────
   A desk goes into a folder by being dropped on it, and comes out by being
   dropped on the tree's background. A folder moves the same way. The kind is
   carried as its own MIME-ish type rather than in the payload, so a folder row
   can accept both and tell them apart without parsing anything.             */

const DRAG_DESK = 'application/x-finspace-desk'
const DRAG_GROUP = 'application/x-finspace-group'

function startDrag(event: DragEvent, kind: 'desk' | 'group', id: string): void {
  const type = kind === 'desk' ? DRAG_DESK : DRAG_GROUP
  event.dataTransfer.setData(type, id)
  // A plain-text fallback so the drag has something to show, and so dropping
  // outside the app does something harmless rather than nothing at all.
  event.dataTransfer.setData('text/plain', id)
  event.dataTransfer.effectAllowed = 'move'
}

/** The id being dragged, if it is of this kind. `types` is the only thing
 *  readable during dragover — `getData` returns '' there, by spec. */
function readDrag(event: DragEvent, kind: 'desk' | 'group'): string | null {
  const type = kind === 'desk' ? DRAG_DESK : DRAG_GROUP
  const id = event.dataTransfer.getData(type)
  return id === '' ? null : id
}

function carries(event: DragEvent, kind: 'desk' | 'group'): boolean {
  return event.dataTransfer.types.includes(kind === 'desk' ? DRAG_DESK : DRAG_GROUP)
}

function allowDeskDrop(event: DragEvent): void {
  if (!carries(event, 'desk')) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
}

/* ── A folder ───────────────────────────────────────────────────────────── */

function GroupBranch({ node, ctx }: { node: TreeGroup; ctx: RowContext }): JSX.Element {
  const { group, depth } = node
  const open = !ctx.shutGroups.has(group.id)
  const renaming = ctx.renamingGroup === group.id

  const [confirming, setConfirming] = useState<null | 'delete' | 'archive'>(null)
  const [over, setOver] = useState(false)

  // What archiving would take with it, said before it happens rather than
  // discovered afterwards. Counted off the FULL listings on the context, not
  // the filtered tree on screen: a search that hides half a folder must not
  // make the confirm understate what the button does.
  const subtree = subtreeGroupIds(ctx.groups, group.id)
  const under = deskCountUnder(ctx.groups, ctx.desks, group.id)
  const nested = subtree.length - 1
  const holdsSomething = under + nested > 0

  const options: MenuOption<string>[] = [
    { value: 'rename', label: 'Rename' },
    { value: 'add', label: 'New group inside' },
    { value: 'archive', label: 'Archive', hint: describeContents(under, nested) },
    { value: 'delete', label: 'Remove group', hint: 'desks move up' },
    ...(group.parentId === null
      ? []
      : [{ value: 'move:', label: 'Move to top level', hint: 'move' }]),
    ...ctx.moveTargets
      // Neither into itself nor into its own subtree — main refuses both, and
      // a menu that offers a refusal is a menu that lies. Its current parent
      // is left out for the same reason: it is already there.
      .filter((target) => !subtree.includes(target.id) && target.id !== group.parentId)
      .map((target) => ({ value: 'move:' + target.id, label: target.label, hint: 'move' })),
  ]

  function act(value: string): void {
    if (value.startsWith('move:')) {
      const to = value.slice('move:'.length)
      void ctx.onMoveGroup(group.id, to === '' ? null : to)
      return
    }
    if (value === 'rename') ctx.onStartRenameGroup(group.id)
    if (value === 'add') ctx.onAddSubgroup(group.id)
    if (value === 'delete') setConfirming('delete')
    // An EMPTY folder archives on the spot. There is nothing to warn about,
    // and a confirm for a gesture with no consequence is how people learn to
    // click through confirms that do.
    if (value === 'archive') {
      if (holdsSomething) setConfirming('archive')
      else void ctx.onArchiveGroup(group.id, true)
    }
  }

  function onDrop(event: DragEvent): void {
    setOver(false)
    const desk = readDrag(event, 'desk')
    if (desk) {
      event.preventDefault()
      void ctx.onFileDesk(desk, group.id)
      return
    }
    const moved = readDrag(event, 'group')
    if (moved && moved !== group.id) {
      event.preventDefault()
      void ctx.onMoveGroup(moved, group.id)
    }
  }

  return (
    <div className="lib-branch" data-testid={'lib-branch-' + group.id}>
      <div
        className={cn('lib-row lib-row-group', over && 'is-drop')}
        style={{ paddingLeft: indent(depth) }}
        onDragOver={(e) => {
          if (!carries(e, 'desk') && !carries(e, 'group')) return
          e.preventDefault()
          e.stopPropagation()
          e.dataTransfer.dropEffect = 'move'
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <button
          type="button"
          className="lib-caret"
          aria-expanded={open}
          aria-label={(open ? 'Collapse ' : 'Expand ') + group.name}
          title={open ? 'Collapse' : 'Expand'}
          onClick={() => ctx.onToggleGroup(group.id)}
          data-testid={'lib-caret-' + group.id}
        >
          {/* Rotated rather than swapped, so the row never changes width and
              a missing glyph in a fallback font cannot render as a box. */}
          <span className="lib-caret-mark" data-open={open} aria-hidden />
        </button>

        {renaming ? (
          <GroupNameField
            name={group.name}
            onCommit={(name) => void ctx.onRenameGroup(group.id, name)}
            onCancel={ctx.onCancelRenameGroup}
            testId={'lib-rename-group-' + group.id}
          />
        ) : (
          <button
            type="button"
            className="lib-row-open"
            draggable
            onDragStart={(e) => startDrag(e, 'group', group.id)}
            onClick={() => ctx.onToggleGroup(group.id)}
            onDoubleClick={() => ctx.onStartRenameGroup(group.id)}
            title={group.name}
            data-testid={'lib-group-' + group.id}
          >
            <span className="lib-folder" aria-hidden />
            <span className="lib-row-label">{group.name}</span>
            {/* Everything under it, not just what is directly in it — a folder
                holding only sub-folders that reads "0" looks empty and is not. */}
            <span className="t-hint shrink-0">{node.total}</span>
          </button>
        )}

        <Menu
          label={'Actions for ' + group.name}
          options={options}
          onSelect={act}
          className="lib-row-menu"
          align="end"
          testId={'lib-menu-group-' + group.id}
        >
          <span aria-hidden>···</span>
        </Menu>
      </div>

      {confirming === 'delete' ? (
        <Confirm
          question={'remove ' + group.name + '? its desks move up'}
          verb="Remove"
          onConfirm={() => {
            setConfirming(null)
            void ctx.onDeleteGroup(group.id)
          }}
          onCancel={() => setConfirming(null)}
          depth={depth}
          testId={'lib-confirm-remove-' + group.id}
        />
      ) : null}

      {confirming === 'archive' ? (
        <Confirm
          question={'archive ' + group.name + ' and ' + describeContents(under, nested) + '?'}
          verb="Archive"
          onConfirm={() => {
            setConfirming(null)
            void ctx.onArchiveGroup(group.id, true)
          }}
          onCancel={() => setConfirming(null)}
          depth={depth}
          testId={'lib-confirm-archive-' + group.id}
        />
      ) : null}

      {open ? (
        <>
          {node.groups.map((child) => (
            <GroupBranch key={child.group.id} node={child} ctx={ctx} />
          ))}
          {node.desks.map((row) => (
            <DeskLine key={row.id} row={row} depth={depth + 1} ctx={ctx} />
          ))}
          {node.total === 0 ? (
            <p
              className="lib-empty t-hint"
              style={{ paddingLeft: indent(depth + 1) + 20 }}
              data-testid={'lib-hollow-' + group.id}
            >
              empty — drop a desk here
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  )
}

/** "2 desks and 1 group" — the sentence a confirm needs, in the one place it
 *  is built, so the menu hint and the confirm can never disagree. */
function describeContents(desks: number, groups: number): string {
  const parts: string[] = []
  if (desks > 0) parts.push(desks + ' desk' + (desks === 1 ? '' : 's'))
  if (groups > 0) parts.push(groups + ' group' + (groups === 1 ? '' : 's'))
  return parts.length === 0 ? 'nothing in it' : parts.join(' and ')
}

/** 8px base, 12px a level. Deeper than about four levels and a 220px rail has
 *  no room left for a name, which is why main caps the nesting at six. */
function indent(depth: number): number {
  return 8 + depth * 12
}

/* ── A desk ─────────────────────────────────────────────────────────────── */

function DeskLine({
  row,
  depth,
  ctx,
}: {
  row: DeskRow
  depth: number
  ctx: RowContext
}): JSX.Element {
  const [renaming, setRenaming] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const active = row.id === ctx.activeId
  const busy = ctx.busyId === row.id || ctx.titlingId === row.id

  const options: MenuOption<string>[] = [
    { value: 'rename', label: 'Rename' },
    { value: 'archive', label: 'Archive', hint: 'out of the list, not deleted' },
    { value: 'delete', label: 'Delete', hint: 'the saved copy' },
    ...(row.groupId === null ? [] : [{ value: 'move:', label: 'Move to top level', hint: 'move' }]),
    ...ctx.moveTargets
      .filter((target) => target.id !== row.groupId)
      .map((target) => ({ value: 'move:' + target.id, label: target.label, hint: 'move' })),
  ]

  function act(value: string): void {
    if (value.startsWith('move:')) {
      const to = value.slice('move:'.length)
      void ctx.onFileDesk(row.id, to === '' ? null : to)
      return
    }
    if (value === 'rename') setRenaming(true)
    if (value === 'archive') void ctx.onArchiveDesk(row.id, true)
    if (value === 'delete') setConfirming(true)
  }

  return (
    <div className="lib-branch">
      <div
        className={cn('lib-row', active && 'is-active', busy && 'is-busy')}
        style={{ paddingLeft: indent(depth) }}
      >
        {renaming ? (
          <>
            <span className="lib-caret" aria-hidden />
            <GroupNameField
              name={row.name}
              onCommit={(name) => {
                setRenaming(false)
                void ctx.onRenameDesk(row.id, name)
              }}
              onCancel={() => setRenaming(false)}
              testId={'lib-rename-desk-' + row.id}
            />
          </>
        ) : (
          <>
            {/* The caret slot is reserved on a desk row that has nothing to
                expand. Without it a desk's name sits 16px left of the folder
                names above it and the column reads ragged. */}
            <span className="lib-caret" aria-hidden />
            <button
              type="button"
              className="lib-row-open"
              draggable
              onDragStart={(e) => startDrag(e, 'desk', row.id)}
              onClick={() => ctx.onOpen(row.id)}
              onDoubleClick={() => setRenaming(true)}
              title={row.name}
              aria-current={active}
              data-active={active}
              data-testid={'lib-desk-' + row.id}
            >
              <span className="lib-dot" data-active={active} aria-hidden />
              <span className="lib-row-label">{row.name}</span>
              <span
                className="t-hint shrink-0"
                // A name that changes on its own reads as a glitch. The
                // ellipsis says the model is still writing this one, and it is
                // the same mark a row being opened wears — both mean "this row
                // is mid-something".
                title={ctx.titlingId === row.id ? 'naming this desk…' : undefined}
              >
                {busy ? '…' : formatRelativeTime(row.updatedAt)}
              </span>
            </button>
          </>
        )}

        <Menu
          label={'Actions for ' + row.name}
          options={options}
          onSelect={act}
          className="lib-row-menu"
          align="end"
          testId={'lib-menu-desk-' + row.id}
        >
          <span aria-hidden>···</span>
        </Menu>
      </div>

      {confirming ? (
        <Confirm
          question="delete the saved copy?"
          verb="Delete"
          danger
          onConfirm={() => {
            setConfirming(false)
            void ctx.onDeleteDesk(row.id)
          }}
          onCancel={() => setConfirming(false)}
          depth={depth}
          testId={'lib-confirm-desk-' + row.id}
        />
      ) : null}
    </div>
  )
}

/* ── The archive ────────────────────────────────────────────────────────────
   A drawer at the foot of the rail rather than a second screen. Archiving is
   the answer to "this is finished but deleting it feels wrong", and an answer
   you cannot see the results of is one nobody trusts enough to use — so the
   drawer states its count even while it is shut, and opens in place.

   It draws the SAME tree the live list does, from the same builder, so an
   archived project keeps the shape it had. What differs is the verbs: restore
   and delete, and nothing that would file something deeper into a drawer.  */

function ArchiveDrawer({
  tree,
  ctx,
  count,
}: {
  tree: DeskTree
  ctx: RowContext
  count: number
}): JSX.Element | null {
  const [open, setOpen] = useState(false)

  // Nothing archived, no drawer. An "Archive (0)" row is a permanent reminder
  // of a feature nobody is using.
  if (count === 0 && tree.groups.length === 0) return null

  return (
    <div className="lib-archive" data-testid="lib-archive">
      <button
        type="button"
        className="lib-archive-head"
        aria-expanded={open}
        title={open ? 'Collapse the archive' : 'Expand the archive'}
        onClick={() => setOpen((v) => !v)}
        data-testid="lib-archive-toggle"
      >
        <span className="lib-caret-mark" data-open={open} aria-hidden />
        <span className="t-label">Archive</span>
        <div className="flex-1" />
        <span className="t-hint">{count}</span>
      </button>

      {open ? (
        <div className="lib-archive-body" data-testid="lib-archive-body">
          {tree.groups.map((node) => (
            <ArchivedGroup key={node.group.id} node={node} ctx={ctx} />
          ))}
          {tree.desks.map((row) => (
            <ArchivedDesk key={row.id} row={row} depth={0} ctx={ctx} />
          ))}
        </div>
      ) : null}
    </div>
  )
}

function ArchivedGroup({ node, ctx }: { node: TreeGroup; ctx: RowContext }): JSX.Element {
  const { group, depth } = node
  return (
    <div className="lib-branch" data-testid={'lib-archived-group-' + group.id}>
      <div className="lib-row lib-row-group" style={{ paddingLeft: indent(depth) }}>
        <span className="lib-caret" aria-hidden />
        <span className="lib-row-open lib-row-static" title={group.name}>
          <span className="lib-folder" aria-hidden />
          <span className="lib-row-label">{group.name}</span>
          <span className="t-hint shrink-0">{node.total}</span>
        </span>
        <button
          type="button"
          className="lib-restore"
          title={'Restore ' + group.name + ' and everything in it'}
          onClick={() => void ctx.onArchiveGroup(group.id, false)}
          data-testid={'lib-restore-group-' + group.id}
        >
          Restore
        </button>
      </div>

      {/* Always open. The archive is a place you go to find one thing; making
          you expand folders inside a drawer you already expanded is a second
          door on the same room. */}
      {node.groups.map((child) => (
        <ArchivedGroup key={child.group.id} node={child} ctx={ctx} />
      ))}
      {node.desks.map((row) => (
        <ArchivedDesk key={row.id} row={row} depth={depth + 1} ctx={ctx} />
      ))}
    </div>
  )
}

function ArchivedDesk({
  row,
  depth,
  ctx,
}: {
  row: DeskRow
  depth: number
  ctx: RowContext
}): JSX.Element {
  const [confirming, setConfirming] = useState(false)
  return (
    <div className="lib-branch">
      <div className="lib-row" style={{ paddingLeft: indent(depth) }}>
        <span className="lib-caret" aria-hidden />
        <span className="lib-row-open lib-row-static" title={row.name}>
          <span className="lib-dot" aria-hidden />
          <span className="lib-row-label">{row.name}</span>
        </span>
        <button
          type="button"
          className="lib-restore"
          title={'Put ' + row.name + ' back in the list'}
          onClick={() => void ctx.onArchiveDesk(row.id, false)}
          data-testid={'lib-restore-desk-' + row.id}
        >
          Restore
        </button>
        <button
          type="button"
          className="lib-row-menu"
          title={'Delete ' + row.name + ' for good'}
          aria-label={'Delete ' + row.name}
          onClick={() => setConfirming(true)}
          data-testid={'lib-purge-' + row.id}
        >
          <span aria-hidden>×</span>
        </button>
      </div>

      {confirming ? (
        <Confirm
          question="delete the saved copy?"
          verb="Delete"
          danger
          onConfirm={() => {
            setConfirming(false)
            void ctx.onDeleteDesk(row.id)
          }}
          onCancel={() => setConfirming(false)}
          depth={depth}
          testId={'lib-confirm-purge-' + row.id}
        />
      ) : null}
    </div>
  )
}

/* ── Two shared pieces ──────────────────────────────────────────────────── */

/**
 * A name being edited, in place.
 *
 * Enter commits, Escape abandons, and losing focus commits — because a rail is
 * narrow and clicking away from a half-typed name is far more often "I am
 * done" than "throw that away". Escape is the gesture for the other one.
 */
function GroupNameField({
  name,
  onCommit,
  onCancel,
  testId,
}: {
  name: string
  onCommit: (name: string) => void
  onCancel: () => void
  testId: string
}): JSX.Element {
  const [draft, setDraft] = useState(name)
  const settled = useRef(false)

  function commit(): void {
    if (settled.current) return
    settled.current = true
    const next = draft.trim()
    if (next === '' || next === name) onCancel()
    else onCommit(next)
  }

  return (
    <input
      className="field lib-rename"
      value={draft}
      autoFocus
      aria-label={'Rename ' + name}
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          settled.current = true
          onCancel()
        }
      }}
      data-testid={testId}
    />
  )
}

/**
 * A question asked under the row it is about.
 *
 * Under, not over: the sentence and the thing it describes are never on
 * opposite sides of the rail, and the row stays readable while you answer.
 */
function Confirm({
  question,
  verb,
  danger = false,
  onConfirm,
  onCancel,
  depth,
  testId,
}: {
  question: string
  verb: string
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
  depth: number
  testId: string
}): JSX.Element {
  return (
    <div className="lib-confirm" style={{ paddingLeft: indent(depth) + 20 }} data-testid={testId}>
      <span className="t-hint">{question}</span>
      <div className="lib-confirm-acts">
        <button
          type="button"
          className={cn('btn', danger && 'btn-danger')}
          onClick={onConfirm}
          data-testid={testId + '-confirm'}
        >
          {verb}
        </button>
        <button
          type="button"
          className="btn"
          onClick={onCancel}
          data-testid={testId + '-cancel'}
        >
          Keep
        </button>
      </div>
    </div>
  )
}
