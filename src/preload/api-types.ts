import type {
  AgentEvent,
  AgentSendRequest,
  AgentSendResult,
  AgentTitleRequest,
} from '../shared/agent-events'
/**
 * The shapes that cross the contextBridge.
 *
 * Types only, and no runtime: main, preload and the renderer can all reference
 * it without any of them depending on another layer's code. The channel NAMES
 * live in src/shared/ipc-channels.ts; the payload SHAPES live here, next to the
 * bridge that carries them.
 *
 * The market types are IMPORTED from `@shared/models`, not restated. Those are
 * the normalized models the provider layer already owns, and a second
 * declaration of `FeedState` in the bridge would be the live drift risk — a
 * copy that is right until the day it quietly isn't.
 *
 * (It sits under src/preload rather than src/shared because src/shared is
 * owned by the workspace and provider layers; the renderer-facing API surface
 * belongs to the preload.)
 */

import type { Millis, Symbol, Timeframe } from '@shared/primitives'
import type { FeedKey, FeedState } from '@shared/models/feed'
import type {
  Candle,
  FundingHistoryPoint,
  MarketSnapshot,
  OrderBook,
} from '@shared/models/market'
import type { AccountState } from '@shared/models/account'

/**
 * Where a saved desk sits in the library, and whether it is still in it.
 *
 * Both fields live on the ENVELOPE rather than in the workspace body, and
 * that is the whole reason the sidebar can move and archive a desk without
 * deserializing a grid of windows: filing is a property of the library, not
 * of the layout. A desk that has never been filed carries `groupId: null` and
 * sits at the top level; one that has never been archived carries
 * `archivedAt: null`.
 */
export interface FinSpaceDeskFiling {
  /** The group this desk is filed under, or null for the top level. Main does
   *  not verify the group exists — a desk whose group was deleted is shown at
   *  the top level rather than hidden, which is the recoverable failure. */
  groupId: string | null
  /** ISO-8601 stamp of when it was archived, or null while it is live. A
   *  stamp rather than a boolean so "archived in March" is answerable later,
   *  and so restoring is `null` rather than a second field. */
  archivedAt: string | null
}

/** A saved workspace as it sits on disk. `workspace` is the serialized
 *  Workspace owned by the workspace-protocol layer — main persists it
 *  verbatim and never inspects it, hence `unknown`. */
export interface FinSpaceWorkspaceRecord extends FinSpaceDeskFiling {
  /** Envelope version, owned by main. The body carries its own. */
  schemaVersion: number
  id: string
  name: string
  /** ISO-8601. */
  createdAt: string
  updatedAt: string
  workspace: unknown
}

/** What a workspace picker needs — never the body. Carries the filing,
 *  because the sidebar draws the whole library from the listing alone. */
export interface FinSpaceWorkspaceSummary extends FinSpaceDeskFiling {
  id: string
  name: string
  updatedAt: string
}

export interface FinSpaceSaveWorkspaceRequest {
  id: string
  name: string
  workspace: unknown
  /** Where to file it. Omitted on a re-save, which keeps whatever filing the
   *  desk already had — saving a desk must not move it out of its group. */
  groupId?: string | null
}

/* ── Groups ─────────────────────────────────────────────────────────────── */

/**
 * One folder in the desk library.
 *
 * A group holds desks and other groups, to any depth. It is pure filing: it
 * owns no layout, no context and no window, so archiving or deleting one is
 * never a way to lose work — deleting lifts its contents up to its parent,
 * and archiving takes the whole subtree out of the live list without touching
 * a single saved body.
 */
export interface FinSpaceDeskGroup {
  /** `grp_<ISO-8601>`, minted by main. */
  id: string
  name: string
  /** The group this one is nested in, or null at the top level. */
  parentId: string | null
  /** ISO-8601. */
  createdAt: string
  /** Archived with everything under it, or null while it is live. */
  archivedAt: string | null
}

export interface FinSpaceCreateGroupRequest {
  name: string
  parentId?: string | null
}

/** Every field optional but the id: this is a patch, and an absent key means
 *  "leave it alone" rather than "clear it". */
export interface FinSpaceUpdateGroupRequest {
  id: string
  name?: string
  parentId?: string | null
}

/* ── Market ────────────────────────────────────────────────────────────── */

/** Where the numbers come from. `fixture` is the synthetic venue — the UI is
 *  required to say so on screen, which is the only reason this crosses the
 *  bridge at all. */
export type FinSpaceDataSource = 'live' | 'fixture'

/** One-shot reads. Mirrors `MarketFetchRequest` in the provider layer, which
 *  validates the same shapes on arrival. */
export type FinSpaceMarketFetch =
  | { kind: 'candles'; symbol: Symbol; timeframe: Timeframe; limit?: number; endTime?: Millis }
  | { kind: 'orderbook'; symbol: Symbol }
  | { kind: 'snapshot'; symbol: Symbol }
  | { kind: 'funding-history'; symbol: Symbol; lookbackMs?: Millis }
  | { kind: 'account'; address: string }
  | { kind: 'symbols' }

export type FinSpaceMarketFetchResult =
  | { kind: 'candles'; candles: Candle[] }
  | { kind: 'orderbook'; book: OrderBook }
  | { kind: 'snapshot'; snapshot: MarketSnapshot }
  | { kind: 'funding-history'; points: FundingHistoryPoint[] }
  | { kind: 'account'; state: AccountState }
  | { kind: 'symbols'; symbols: Symbol[] }

/** A rejected request, in the one error shape the renderer renders. */
export interface FinSpaceMarketFailure {
  error: 'PROVIDER_ERROR' | 'INVALID_REQUEST'
  detail: string
  retryable: boolean
}

/* ── Account ───────────────────────────────────────────────────────────── */

/** A failed account read. Structurally the market failure, and deliberately so
 *  — the renderer renders ONE error contract, and giving the account path
 *  a second shape would mean a second empty/error component to keep in step. */
export type FinSpaceAccountFailure = FinSpaceMarketFailure

/** Success is the whole `AccountState`: summary and positions come from one
 *  upstream call, and showing one refreshed against the other stale is a bug
 *  (see `@shared/models/account`). A failure is told apart by its `error`. */
export type FinSpaceAccountResult = AccountState | FinSpaceAccountFailure


/**
 * `window.api`. Note what is absent: nothing returns the Anthropic API key.
 * The renderer can set one and ask whether one exists, and that is the whole
 * surface — see main/services/settings.ts for why.
 */
export interface FinSpaceApi {
  /** Path lookups for display (log location, userData). */
  getPath(name: 'home' | 'userData' | 'logs' | 'documents'): Promise<string>

  workspaces: {
    list(): Promise<FinSpaceWorkspaceSummary[]>
    load(id: string): Promise<FinSpaceWorkspaceRecord | null>
    /** Resolves to the saved summary, or null if main rejected the id. */
    save(req: FinSpaceSaveWorkspaceRequest): Promise<FinSpaceWorkspaceSummary | null>
    delete(id: string): Promise<boolean>
    /** File a desk under a group, or pass null for the top level. Envelope
     *  only — the body is never read, so this costs one small write and can
     *  ride a drag. */
    setGroup(id: string, groupId: string | null): Promise<FinSpaceWorkspaceSummary | null>
    /** Archive one desk, or restore it. The saved body is untouched either
     *  way: this is a filing change, not a delete. */
    setArchived(id: string, archived: boolean): Promise<FinSpaceWorkspaceSummary | null>
    /** The workspace open at last quit. */
    getLast(): Promise<string | null>
    setLast(id: string | null): Promise<void>
  }

  /**
   * The library's folders. Nestable to any depth, and pure filing —
   * see `FinSpaceDeskGroup`. Every call resolves to null/false rather than
   * throwing when main refuses, because the sidebar reports a refusal in
   * place and carries on drawing the rest of the tree.
   */
  groups: {
    /** Every group, archived ones included — the sidebar needs both the live
     *  tree and the archive drawer, and one listing feeds both. */
    list(): Promise<FinSpaceDeskGroup[]>
    create(req: FinSpaceCreateGroupRequest): Promise<FinSpaceDeskGroup | null>
    /** Rename or re-parent. Re-parenting into the group's own subtree is
     *  refused: that would cut the branch off the tree entirely. */
    update(req: FinSpaceUpdateGroupRequest): Promise<FinSpaceDeskGroup | null>
    /** Archive or restore a group AND everything under it — sub-groups and
     *  every desk filed in them. Resolves to the number of things it touched. */
    setArchived(id: string, archived: boolean): Promise<number>
    /** Removes the folder only. Its sub-groups and desks move up to its
     *  parent, so a delete can never take work with it. */
    remove(id: string): Promise<boolean>
  }

  /**
   * Market data. Note there is no `get(symbol)` here and never will be: a
   * window subscribes to a KEY and main's registry collapses N subscribers to
   * one upstream feed. Fetch is for the things a window wants once — a
   * backfill, a funding series — not for the things it watches.
   */
  market: {
    /** 'live' or 'fixture'. For display only. */
    source(): Promise<FinSpaceDataSource>
    /** Refcounted. Subscribing twice to the same key from one renderer is
     *  idempotent; the first `onUpdate` after this call replays current state,
     *  including the `loading` state of a key nobody has opened before. */
    subscribe(key: FeedKey): Promise<null | { error: string; detail: string }>
    unsubscribe(key: FeedKey): Promise<null | { error: string; detail: string }>
    /** Reopen a failed key now rather than waiting out its backoff. */
    retry(key: FeedKey): Promise<null | { error: string; detail: string }>
    fetch(request: FinSpaceMarketFetch): Promise<FinSpaceMarketFetchResult | FinSpaceMarketFailure>
    /** Returns its own unsubscribe. Every feed this renderer holds arrives on
     *  this one listener; demultiplex on `state.id`. */
    onUpdate(listener: (state: FeedState) => void): () => void
  }

  /**
   * The account. An address is a PUBLIC identifier, never a credential:
   * there is no connect, no signature and no key here, and the only thing that
   * crosses is a `0x` + 40 hex string going one way and read-only state coming
   * back.
   *
   * One address at a time, for the APP rather than for a desk: main owns it,
   * persists it, and hands it back at boot. It is deliberately not part of a
   * saved workspace — a desk describes a layout, and a wallet is not one.
   */
  account: {
    /** The address a previous session left, or null if none was ever added.
     *  Read once at boot; the renderer holds it from then on. */
    getAddress(): Promise<string | null>
    /** Set the account, or pass null to clear it. Persists for next boot AND
     *  points the feed, tearing the previous address down in the same call so a
     *  second paste cannot leave the first wallet polling. Resolves to
     *  null on success, or to a rejection with a message worth showing. */
    setAddress(address: string | null): Promise<null | { error: string; detail: string }>
    /** Summary and positions, once, without taking a ref. For a caller that
     *  wants a value now rather than a feed to watch. */
    summary(address: string): Promise<FinSpaceAccountResult>
    /** Returns its own unsubscribe. Only account states arrive here; market
     *  feeds stay on `market.onUpdate`. */
    onUpdate(listener: (state: FeedState<'account'>) => void): () => void
  }

  agent: {
    /** Run one instruction against the desk. Narration and per-tool-call
     *  workspace updates arrive on onEvent, not in the return value.
     *
     *  There is no key to set or check: the loop runs in main on the user's
     *  Claude Code subscription, so this app stores no credential. */
    send(request: AgentSendRequest): Promise<AgentSendResult>
    /** Abort the turn in flight, if any. */
    cancel(): Promise<void>
    /** A short name for a desk, written by the model from the request that
     *  built it. Resolves to null whenever it cannot be had — offline, signed
     *  out, or a reply that did not look like a title — because the caller
     *  saved the desk under a derived name before ever asking. */
    title(request: AgentTitleRequest): Promise<string | null>
    /** Returns its own unsubscribe. Events are tagged with the turnId that
     *  send() was called with. */
    onEvent(listener: (event: AgentEvent) => void): () => void
  }
}
