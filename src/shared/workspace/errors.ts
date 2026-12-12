// Structured tool errors.
//
// The agent is a fallible caller: it will reference a window it just removed,
// invent a config key, or ask for geometry that does not fit. None of that may
// throw and none of it may mutate state — every failure comes back as a value
// the model can read and correct itself from, which is why the payload is flat
// JSON with a machine code first and prose second.

/** Closed set. Adding a code is a protocol change — the agent's system prompt
 *  documents what each one means, so a silent addition is invisible to it. */
export type WorkspaceErrorCode =
  /** `windowId` names a window that is not in the workspace. */
  | 'WINDOW_NOT_FOUND'
  /** Tool name is not one this reducer implements. */
  | 'UNKNOWN_TOOL'
  /** Arguments failed the tool's zod schema. `issues` carries the detail. */
  | 'INVALID_ARGUMENTS'
  /** `config` is well-formed but wrong for THIS window's type. */
  | 'INVALID_CONFIG'
  /** Requested x/y/w/h would leave the 12-column grid. */
  | 'GEOMETRY_OUT_OF_RANGE'
  /** Refusing to create window N+1; the desk has a hard cap. */
  | 'WINDOW_LIMIT_REACHED'
  /** The last agent window may not be removed — it is the control surface. */
  | 'IMMUTABLE_WINDOW'
  /** Persisted blob is not a workspace, or its schemaVersion is unreadable. */
  | 'MALFORMED_WORKSPACE'

/** One zod issue, flattened. Dotted `path` because the model reads it as text. */
export interface WorkspaceErrorIssue {
  path: string
  message: string
}

/**
 * Deliberately flat, e.g. `{ "error": "WINDOW_NOT_FOUND",
 * "windowId": "win_17" }`. Optional fields appear only when they say something —
 * every extra key costs tokens on a path the agent hits often.
 */
export interface WorkspaceError {
  error: WorkspaceErrorCode
  message: string
  windowId?: string
  tool?: string
  issues?: WorkspaceErrorIssue[]
}

export function workspaceError(
  error: WorkspaceErrorCode,
  message: string,
  extra?: Omit<WorkspaceError, 'error' | 'message'>,
): WorkspaceError {
  return { error, message, ...extra }
}

/** Zod's issue list, reduced to what the model needs to fix its next call. */
export function issuesFrom(
  issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[],
): WorkspaceErrorIssue[] {
  return issues.map((i) => ({
    path: i.path.map(String).join('.') || '(root)',
    message: i.message,
  }))
}
