// IPC channel names — used by main, preload, and renderer.
// One place, so a rename is a compile error rather than a silent no-op.
//
// OWNERSHIP: this file is edited by whoever adds a channel, but the SHAPE of
// each payload belongs to the layer that owns the feature. Keep names
// namespaced `domain:verb`.

export const IPC = {
  // ── System ──────────────────────────────────────────────────────────────
  APP_GET_PATH: 'app:get-path',

  // ── Workspace persistence (main owns the userData JSON store) ───────────
  /** List saved workspaces (id + name + updatedAt only, not full bodies). */
  WORKSPACE_LIST: 'workspace:list',
  /** Load one saved workspace by id → full serialized Workspace. */
  WORKSPACE_LOAD: 'workspace:load',
  /** Persist a full serialized Workspace (create or overwrite by id). */
  WORKSPACE_SAVE: 'workspace:save',
  WORKSPACE_DELETE: 'workspace:delete',
  /** File a desk under a group (or null for the top level). Envelope-only —
   *  main rewrites the wrapper and hands the body straight back through. */
  WORKSPACE_SET_GROUP: 'workspace:set-group',
  /** Archive or restore ONE desk. The body is never touched; archiving is a
   *  filing change, and the only channel that deletes is WORKSPACE_DELETE. */
  WORKSPACE_SET_ARCHIVED: 'workspace:set-archived',
  /** The workspace that was open at quit — restored on next boot. */
  WORKSPACE_GET_LAST: 'workspace:get-last',
  WORKSPACE_SET_LAST: 'workspace:set-last',

  // ── Desk groups (the library's folders — see api-types) ─────────────────
  /** Every group, archived ones included: one listing feeds both the live
   *  tree and the archive drawer. */
  GROUP_LIST: 'group:list',
  GROUP_CREATE: 'group:create',
  /** Rename or re-parent. Re-parenting into its own subtree is refused. */
  GROUP_UPDATE: 'group:update',
  /** Archive or restore a group AND its whole subtree — sub-groups and every
   *  desk filed under them, in one call, so the two can never disagree. */
  GROUP_SET_ARCHIVED: 'group:set-archived',
  /** Removes the folder; its contents move up to its parent. */
  GROUP_DELETE: 'group:delete',

  // ── Market data (main owns the single cache + WS; renderer subscribes) ──
  /** Refcounted subscribe to a data key. Payload identifies symbol + kind
   *  (+ timeframe for candles). Main dedupes: N subscribers, one upstream. */
  MARKET_SUBSCRIBE: 'market:subscribe',
  MARKET_UNSUBSCRIBE: 'market:unsubscribe',
  /** Push channel — main → renderer, one message per key update. */
  MARKET_UPDATE: 'market:update',
  /** One-shot fetch that bypasses the subscription registry (candles
   *  backfill, etc). */
  MARKET_FETCH: 'market:fetch',
  /** Ask the registry to reopen a failed key now, instead of waiting out its
   *  backoff — what a window's "retry" affordance calls. */
  MARKET_RETRY: 'market:retry',
  /** 'live' | 'fixture'. Reported so the UI can SAY which it is; no window may
   *  branch on it, or the two stop being the same code path. */
  MARKET_SOURCE: 'market:source',

  // ── Account ─────────────────────────────────────────────────────────────
  /** THE account: persists the address AND points this renderer's feed
   *  at it. App-level, not desk-level — see main/services/settings.ts. */
  ACCOUNT_SET_ADDRESS: 'account:set-address',
  /** The address a previous session left behind. Read once at boot; null means
   *  no account has been added yet. */
  ACCOUNT_GET_ADDRESS: 'account:get-address',
  ACCOUNT_GET_SUMMARY: 'account:get-summary',
  ACCOUNT_UPDATE: 'account:update',

  // ── Agent (the loop runs in main on the Claude Code subscription) ──────
  /** Send a user instruction + current workspace state. Main runs the tool
   *  loop and streams back narration + applied tool calls. */
  AGENT_SEND: 'agent:send',
  /** Streamed narration tokens and tool-call events, main → renderer. */
  AGENT_EVENT: 'agent:event',
  AGENT_CANCEL: 'agent:cancel',
  /** Ask the model to name a desk that was just saved. One shot, no tools,
   *  no events — the caller already has a name and only wants a better one. */
  AGENT_TITLE: 'agent:title',

} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]
