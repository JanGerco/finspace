// Serialization.
//
// Main's workspace store writes and reads this blob opaquely — it never looks
// inside. That makes validity our problem, not its: a workspace that fails to
// parse on load must come back as a structured error the UI can show, never as a
// half-populated object that crashes three windows later.
//
// The envelope carries a schemaVersion separate from the workspace body so a
// future migration can read the version of a blob it cannot otherwise parse.

import type { WorkspaceError } from './errors'
import { issuesFrom, workspaceError } from './errors'
import { resolveOverlaps } from './layout'
import { SCHEMA_VERSION, serializedWorkspaceSchema, workspaceSchema } from './schemas'
import type { SerializedWorkspace, Workspace, WorkspaceSummary } from './types'

export { SCHEMA_VERSION }

export type DeserializeResult =
  | {
      ok: true
      workspace: Workspace
      /** Set when the file carried an account address in its context — see
       *  `withoutLegacyContext`. The caller decides what to do with it; the
       *  workspace it comes back with no longer has one. */
      legacyAccountAddress?: string
    }
  | ({ ok: false } & WorkspaceError)

/** The versioned envelope, as a plain object. Use when the caller does its own
 *  JSON encoding (IPC structured clone, for instance). */
export function toSerializable(workspace: Workspace): SerializedWorkspace {
  return { schemaVersion: SCHEMA_VERSION, workspace }
}

export function serializeWorkspace(workspace: Workspace): string {
  return JSON.stringify(toSerializable(workspace))
}

/**
 * Accepts a JSON string or an already-parsed value, so the same function guards
 * a file read and an IPC payload. Never throws.
 */
export function deserializeWorkspace(input: unknown): DeserializeResult {
  let value: unknown = input
  if (typeof input === 'string') {
    try {
      value = JSON.parse(input)
    } catch {
      return {
        ok: false,
        ...workspaceError('MALFORMED_WORKSPACE', 'Saved workspace is not valid JSON.'),
      }
    }
  }

  const legacyAccountAddress = accountAddressIn(value)
  const parsed = serializedWorkspaceSchema.safeParse(
    withoutLegacyContext(withoutRetiredWindows(value)),
  )
  if (!parsed.success) {
    return {
      ok: false,
      ...workspaceError(
        'MALFORMED_WORKSPACE',
        `Saved workspace does not match schema version ${SCHEMA_VERSION}.`,
        { issues: issuesFrom(parsed.error.issues) },
      ),
    }
  }

  // Compacted rather than returned as-is: if a retired window was dropped above,
  // its slot is a gap the grid would silently close on mount, leaving the store
  // and the screen describing different desks until the next drag.
  const workspace = parsed.data.workspace
  return {
    ok: true,
    workspace: { ...workspace, windows: resolveOverlaps(workspace.windows) },
    ...(legacyAccountAddress !== undefined ? { legacyAccountAddress } : {}),
  }
}

/**
 * Context keys this app used to have.
 *
 * `accountAddress` was one, and it was the wrong home for a wallet: the desk
 * owned it, so saving froze whichever address was set at the time and loading
 * imposed it — usually none — on the app. It is app state now (settings.json).
 *
 * Every desk saved before that move still names one, and `workspaceContextSchema`
 * is strict, so leaving it in place would make those files unreadable. It is
 * dropped here and reported through `legacyAccountAddress`, so a caller that has
 * no account yet can adopt the one the file was carrying instead of making the
 * user paste it again.
 *
 * Like the retired windows above, this is NOT a schema version bump. Those files
 * are honestly version 1; the set of context keys inside them shrank.
 */
const RETIRED_CONTEXT_KEYS = ['accountAddress'] as const

function accountAddressIn(value: unknown): string | undefined {
  const context = contextOf(value)
  const address = context?.['accountAddress']
  return typeof address === 'string' && address !== '' ? address : undefined
}

function withoutLegacyContext(value: unknown): unknown {
  const context = contextOf(value)
  if (context === null) return value
  if (!RETIRED_CONTEXT_KEYS.some((key) => key in context)) return value

  const kept = { ...context }
  for (const key of RETIRED_CONTEXT_KEYS) delete kept[key]

  const envelope = value as { workspace: object }
  return { ...envelope, workspace: { ...envelope.workspace, context: kept } }
}

/** The context object inside an envelope, or null if this value is not shaped
 *  like one. Everything here runs BEFORE validation, so nothing may be assumed. */
function contextOf(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null) return null
  const workspace = (value as { workspace?: unknown }).workspace
  if (typeof workspace !== 'object' || workspace === null) return null
  const context = (workspace as { context?: unknown }).context
  if (typeof context !== 'object' || context === null) return null
  return context as Record<string, unknown>
}

/**
 * Window types this app used to have.
 *
 * The agent window was removed once the rail proved to be the agent's real
 * home: it showed the same conversation from the same store, and cost a quarter
 * of the desk to duplicate something already permanently on screen.
 *
 * A desk saved before that still names one. Refusing to open it would punish
 * the user for a decision we made, so the window is dropped and the rest of the
 * desk loads — and the hole it leaves is closed, because a workspace whose
 * stored layout disagrees with what the grid renders is exactly the drift to prevent.
 *
 * This is NOT a schema version bump. Those files are honestly version 1; it is
 * the set of window types inside that shrank. Bumping would reject them outright
 * and defeat the point.
 */
const RETIRED_WINDOW_TYPES: ReadonlySet<string> = new Set(['agent'])

function withoutRetiredWindows(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value
  const envelope = value as { workspace?: unknown }

  const workspace = envelope.workspace
  if (typeof workspace !== 'object' || workspace === null) return value

  const windows = (workspace as { windows?: unknown }).windows
  if (!Array.isArray(windows)) return value

  const kept = windows.filter((window) => !isRetired(window))
  // Untouched files take the identity path, so the ordinary load allocates
  // nothing and cannot be perturbed by this at all.
  if (kept.length === windows.length) return value

  return { ...envelope, workspace: { ...workspace, windows: kept } }
}

function isRetired(window: unknown): boolean {
  if (typeof window !== 'object' || window === null) return false
  const type = (window as { type?: unknown }).type
  return typeof type === 'string' && RETIRED_WINDOW_TYPES.has(type)
}

/** Validate a workspace that never left memory — used when the renderer hands a
 *  store snapshot to main for saving, so a corrupt in-memory state is caught
 *  before it reaches disk rather than after. */
export function validateWorkspace(input: unknown): DeserializeResult {
  const parsed = workspaceSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      ...workspaceError('MALFORMED_WORKSPACE', 'Not a valid workspace.', {
        issues: issuesFrom(parsed.error.issues),
      }),
    }
  }
  return { ok: true, workspace: parsed.data }
}

/** Row for the saved-workspace picker; avoids loading every full body. */
export function summarize(workspace: Workspace): WorkspaceSummary {
  return {
    id: workspace.id,
    name: workspace.name,
    updatedAt: workspace.updatedAt,
    windowCount: workspace.windows.length,
  }
}
