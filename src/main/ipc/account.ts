// The account channels: one public address in, positions out.
//
// Shaped like ./market.ts, because it is the same boundary work — validate,
// refcount per renderer, forward — over a different key. Two things make it
// its own file rather than three more handlers in market.ts:
//
//   * The model is ONE address at a time — for the app, not per desk. This
//     module is where that one address lives: SET_ADDRESS writes it to
//     settings.json and points this renderer's feed at it in the same call,
//     and GET_ADDRESS is how a booting renderer finds out what it is.
//
//     It used to be desk state (`workspace.context.accountAddress`). That made
//     the account a property of the layout: saving snapshotted it, loading
//     replaced it, and a desk saved before the address was pasted came back
//     with no account at all. A person has one wallet, not one per desk.
//
//     Setting a second address must tear the first down in the same call, or
//     the old wallet keeps polling with nobody watching it — the refcount leak
//     the registry exists to prevent. So this module also remembers the key it opened.
//
//     Note what that costs: the renderer calls SET_ADDRESS to persist, so a
//     connected account holds ONE key open whether or not a positions window is
//     on the desk. Deliberate, and bounded — it is the wallet the user just
//     asked us to watch, the registry collapses it with the positions window's
//     own subscription, and it is released when the address changes or the
//     window dies. If it ever needs to stop, the fix is to split persistence
//     off into its own channel, not to leave the feed dangling.
//   * Read-only is a property of the surface, not of a code path.
//     The only input any handler here accepts is an address string, and the
//     only calls it can make are `subscribe` and `fetch` on an account key.
//     There is deliberately no seam for a key, a signature or an order.
//
// The hub is the one market.ts built. An account feed on a second hub would be
// a second upstream poller for the same wallet, which is exactly the
// one-upstream-per-key guarantee the registry makes.

import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { IPC } from '../../shared/ipc-channels'
import type { FeedKey, FeedState } from '@shared/models/feed'
import type { AccountState } from '@shared/models/account'
import { getLogger } from '../services/logger'
import {
  parseFeedKey,
  ProviderError,
  type FeedClient,
  type ProviderHub,
  type RequestRejection,
} from '../providers'
import { getAccountAddress, setAccountAddress } from '../services/settings'
import { marketHub } from './market'

const logger = getLogger('account')

/** What a failed account read looks like on the wire — the same shape the
 *  market channels use, so the renderer has one error contract to render. */
export interface AccountFailure {
  error: 'PROVIDER_ERROR' | 'INVALID_REQUEST'
  detail: string
  retryable: boolean
}

/**
 * The one way this channel's input can be wrong, said in words a person can act
 * on. `parseFeedKey` rejects with zod's issue list, which is a JSON blob — fine
 * for a malformed window config with a dozen fields, useless for a channel
 * whose entire payload is one string.
 */
const ADDRESS_DETAIL = 'expected a public wallet address — 0x followed by 40 hex characters'

interface Held {
  client: FeedClient
  /** The account key currently subscribed for this renderer, or null. */
  key: (FeedKey & { kind: 'account' }) | null
}

/** One entry per renderer, so teardown is per-renderer too. */
const held = new Map<number, Held>()

let hubFor: () => ProviderHub | null = marketHub

function heldFor(sender: WebContents): Held {
  const existing = held.get(sender.id)
  if (existing) return existing

  const hub = hubFor()
  if (hub === null) throw new Error('account channels used before the provider hub was created')

  const entry: Held = {
    client: hub.connect((state: FeedState) => {
      // The client only ever holds account keys, but guarding on kind keeps
      // ACCOUNT_UPDATE honest if that ever stops being true.
      if (state.kind !== 'account') return
      // A destroyed webContents still answers `send` on some platforms and
      // throws on others; guarding is cheaper than either outcome.
      if (sender.isDestroyed()) return
      sender.send(IPC.ACCOUNT_UPDATE, state)
    }),
    key: null,
  }
  held.set(sender.id, entry)

  // 'destroyed' covers close, crash AND reload-into-a-new-context, which is the
  // one that actually bites during development.
  sender.once('destroyed', () => {
    entry.client.dispose()
    held.delete(sender.id)
  })

  return entry
}

function rejection(detail: RequestRejection): AccountFailure {
  return { error: 'INVALID_REQUEST', detail: detail.detail, retryable: false }
}

/** `parseFeedKey` is the single validator for an address anywhere in main: it
 *  enforces the format AND lowercases, so one wallet pasted two ways cannot
 *  become two cache keys. */
function parseAccountKey(raw: unknown): (FeedKey & { kind: 'account' }) | null {
  if (typeof raw !== 'string') return null
  const parsed = parseFeedKey({ kind: 'account', address: raw })
  return parsed.ok && parsed.value.kind === 'account' ? parsed.value : null
}

export interface AccountHandlerOptions {
  /** Test seam. In the app this resolves to the hub market.ts owns, lazily, so
   *  registration order between the two modules cannot matter. */
  hub?: () => ProviderHub | null
}

export function registerAccountHandlers(options: AccountHandlerOptions = {}): void {
  if (options.hub !== undefined) hubFor = options.hub

  /**
   * Set the account: remember `address` for next boot, and point this
   * renderer's feed at it. Pass null (or '') to clear both.
   *
   * Idempotent for the same address, so a renderer that re-announces the
   * address it already had neither churns the feed nor rewrites the file.
   * Returns null on success and a structured rejection otherwise — never
   * throws, because an address typo is a thing to render, not an exception.
   */
  ipcMain.handle(IPC.ACCOUNT_SET_ADDRESS, async (event: IpcMainInvokeEvent, raw: unknown) => {
    const clearing = raw === null || raw === undefined || raw === ''
    const key = clearing ? null : parseAccountKey(raw)

    if (!clearing && key === null) {
      logger.warn('rejected address: not a public wallet address')
      // Nothing is opened, nothing already open is touched, and nothing is
      // written: a typo in a new address must not cost the user the account
      // they are already watching.
      return { error: 'INVALID_REQUEST', detail: ADDRESS_DETAIL } satisfies RequestRejection
    }

    const address = key?.address ?? null
    // Persisted BEFORE the feed is moved, and independently of it: the feed is
    // per-renderer and dies with the window, where this is the answer to "which
    // account is this app watching" and has to outlive every one of them. A
    // renderer whose subscription is already correct can still be the one that
    // finds settings.json empty — a fresh window after an upgrade, say.
    if ((await getAccountAddress()) !== address) await setAccountAddress(address)

    const entry = heldFor(event.sender)
    if (entry.key?.address === key?.address) return null

    if (entry.key !== null) entry.client.unsubscribe(entry.key)
    entry.key = key
    if (key !== null) entry.client.subscribe(key)

    logger.info(key === null ? 'account cleared' : `account set: ${key.address}`)
    return null
  })

  /** What a booting renderer asks so its top bar comes up connected. Reading
   *  costs nothing and opens no feed — a window that wants the data subscribes
   *  through the market channels like every other window does. */
  ipcMain.handle(IPC.ACCOUNT_GET_ADDRESS, (): Promise<string | null> => getAccountAddress())

  /**
   * One-shot read: summary AND positions, because that is what one upstream
   * call produces and showing one refreshed against the other stale is a bug
   * (see `@shared/models/account`). Takes no ref — a caller that wants to keep
   * watching sets the address instead.
   */
  ipcMain.handle(
    IPC.ACCOUNT_GET_SUMMARY,
    async (_event, raw: unknown): Promise<AccountState | AccountFailure> => {
      const key = parseAccountKey(raw)
      if (key === null) {
        return rejection({ error: 'INVALID_REQUEST', detail: ADDRESS_DETAIL })
      }

      const hub = hubFor()
      if (hub === null) {
        return { error: 'PROVIDER_ERROR', detail: 'provider hub not started', retryable: true }
      }

      try {
        const result = await hub.fetch({ kind: 'account', address: key.address })
        // The hub's union is discriminated; an account request cannot come back
        // as anything else, and asserting it would hide the day it does.
        if (result.kind !== 'account') {
          return { error: 'PROVIDER_ERROR', detail: `unexpected result ${result.kind}`, retryable: false }
        }
        return result.state
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        logger.warn(`account fetch failed: ${detail}`)
        return {
          error: 'PROVIDER_ERROR',
          detail,
          retryable: error instanceof ProviderError ? error.retryable : true,
        }
      }
    },
  )

  logger.info('account handlers registered')
}

/** Release every account subscription.
 *
 *  Quit is already covered without this: `disposeMarket` disposes the hub, and
 *  the registry destroys every entry regardless of which client held the ref.
 *  This exists so a test can reset between cases, and so main/index.ts CAN call
 *  it explicitly if the hub ever outlives the window. */
export function disposeAccount(): void {
  for (const entry of held.values()) entry.client.dispose()
  held.clear()
  hubFor = marketHub
}

/** For diagnostics and tests: the address this renderer is watching, if any. */
export function accountAddressFor(senderId: number): string | null {
  return held.get(senderId)?.key?.address ?? null
}
