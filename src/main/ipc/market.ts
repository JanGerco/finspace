// The market channels: where the provider layer meets the renderer.
//
// The shape of this file is dictated by one rule. A window never fetches; it asks
// main for a KEY, and main's registry guarantees that N windows on the same key
// cost one upstream feed. So there is nothing here but boundary work —
// validate, refcount per renderer, forward — and no data logic at all.
//
// Two invariants worth stating, because both are easy to lose later:
//
//   * Every subscription is held against a webContents, and released when that
//     webContents goes away. A reload would otherwise leak a ref per window,
//     and a leaked ref is an upstream feed nobody is watching.
//   * Requests are parsed before they reach a provider. The renderer is our own
//     code, but a channel is still a boundary.

import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { IPC } from '../../shared/ipc-channels'
import type { FeedState } from '@shared/models/feed'
import { getLogger } from '../services/logger'
import {
  parseFeedKey,
  parseMarketFetchRequest,
  ProviderError,
  type FeedClient,
  type ProviderHub,
  type RequestRejection,
} from '../providers'
import { createHubForSource, resolveDataSource, type DataSource } from '../providers/source'

const logger = getLogger('market')

/** What a failed one-shot fetch looks like on the wire. The renderer gets one
 *  error contract across market and agent channels. */
export interface MarketFetchFailure {
  error: 'PROVIDER_ERROR' | 'INVALID_REQUEST'
  detail: string
  retryable: boolean
}

let hub: ProviderHub | null = null
let source: DataSource = 'live'

/** One FeedClient per renderer, so disposal is per-renderer too. */
const clients = new Map<number, FeedClient>()

function clientFor(sender: WebContents): FeedClient {
  const existing = clients.get(sender.id)
  if (existing) return existing

  const client = hub!.connect((state: FeedState) => {
    // A destroyed webContents still answers `send` on some platforms and throws
    // on others; guarding is cheaper than either outcome.
    if (sender.isDestroyed()) return
    sender.send(IPC.MARKET_UPDATE, state)
  })
  clients.set(sender.id, client)

  // 'destroyed' covers close, crash AND reload-into-a-new-context, which is the
  // one that actually bites during development.
  sender.once('destroyed', () => {
    client.dispose()
    clients.delete(sender.id)
  })

  return client
}

function rejection(detail: RequestRejection): MarketFetchFailure {
  return { error: 'INVALID_REQUEST', detail: detail.detail, retryable: false }
}

export function registerMarketHandlers(): void {
  source = resolveDataSource()
  hub = createHubForSource(source)

  if (source === 'fixture') {
    logger.warn('market data source: FIXTURE — synthetic prices, nothing here is real')
  } else {
    logger.info('market data source: live Hyperliquid')
  }

  // The symbol universe, fetched once at boot. Fire-and-forget on
  // purpose: nothing here waits on the venue, and a failure leaves the universe
  // unloaded, which the reducer's listing gate reads as "cannot refuse" rather
  // than as "nothing is listed". The renderer fetches it too, over MARKET_FETCH,
  // because it runs the same reducer in its own process.
  void hub
    .loadSymbolUniverse()
    .then((symbols) => logger.info(`symbol universe: ${symbols.length} market(s) listed`))
    .catch((error: unknown) => {
      logger.warn(`symbol universe unavailable: ${error instanceof Error ? error.message : String(error)}`)
    })

  // The renderer asks so it can SAY so. There is no other consumer: no window
  // may branch on this, or fixture and live stop being the same code path.
  ipcMain.handle(IPC.MARKET_SOURCE, () => source)

  ipcMain.handle(IPC.MARKET_SUBSCRIBE, (event: IpcMainInvokeEvent, raw: unknown) => {
    const parsed = parseFeedKey(raw)
    if (!parsed.ok) {
      logger.warn(`rejected subscribe: ${parsed.rejection.detail}`)
      return parsed.rejection
    }
    clientFor(event.sender).subscribe(parsed.value)
    return null
  })

  ipcMain.handle(IPC.MARKET_UNSUBSCRIBE, (event: IpcMainInvokeEvent, raw: unknown) => {
    const parsed = parseFeedKey(raw)
    if (!parsed.ok) return parsed.rejection
    // No client means this renderer never subscribed to anything — releasing a
    // ref it does not hold would corrupt the count for everyone else.
    clients.get(event.sender.id)?.unsubscribe(parsed.value)
    return null
  })

  ipcMain.handle(IPC.MARKET_RETRY, (event: IpcMainInvokeEvent, raw: unknown) => {
    const parsed = parseFeedKey(raw)
    if (!parsed.ok) return parsed.rejection
    clients.get(event.sender.id)?.retry(parsed.value)
    return null
  })

  ipcMain.handle(IPC.MARKET_FETCH, async (_event, raw: unknown) => {
    const parsed = parseMarketFetchRequest(raw)
    if (!parsed.ok) return rejection(parsed.rejection)
    try {
      return await hub!.fetch(parsed.value)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      logger.warn(`fetch failed: ${detail}`)
      return {
        error: 'PROVIDER_ERROR',
        detail,
        retryable: error instanceof ProviderError ? error.retryable : true,
      } satisfies MarketFetchFailure
    }
  })

  logger.info('market handlers registered')
}

/** Release every subscription and close the upstream. Called on quit — an open
 *  websocket will happily keep the process alive otherwise. */
export function disposeMarket(): void {
  for (const client of clients.values()) client.dispose()
  clients.clear()
  hub?.dispose()
  hub = null
}

/** For diagnostics and tests. */
export function marketDataSource(): DataSource {
  return source
}

/** The one hub, for the other channel modules in this folder — ./account.ts
 *  rides it rather than building its own. A second hub would mean a second
 *  registry, and two upstream pollers for the same key is precisely what the
 *  registry promises cannot happen. Null before `registerMarketHandlers` has run, so
 *  callers must resolve it lazily rather than at import time. */
export function marketHub(): ProviderHub | null {
  return hub
}
