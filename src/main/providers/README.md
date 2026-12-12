# Provider layer

Main-process only. One cache, one WebSocket, shared by every window in the
renderer. Import from `./index.ts` and `@shared/models/*` — never from
`hyperliquid/`, which sits behind `MarketDataProvider` / `AccountProvider`.

## What the IPC handlers call

The `ipcMain` handlers live in `src/main/ipc/` (registered from `handlers.ts`),
not here. This layer exposes exactly what those handlers need:

```ts
import { createProviderHub, parseFeedKey, parseMarketFetchRequest } from '../providers'

const hub = createProviderHub()            // once, at app start
app.on('will-quit', () => hub.dispose())
```

Per renderer, on first use of a market channel:

```ts
const client = hub.connect((state) => webContents.send(IPC.MARKET_UPDATE, state))
webContents.once('destroyed', () => client.dispose())   // releases every ref it held
```

| Channel | Call |
|---|---|
| `MARKET_SUBSCRIBE` | `parseFeedKey(payload)` → `client.subscribe(key)` |
| `MARKET_UNSUBSCRIBE` | `parseFeedKey(payload)` → `client.unsubscribe(key)` |
| `MARKET_UPDATE` | pushed by the `send` callback given to `connect` |
| `MARKET_FETCH` | `parseMarketFetchRequest(payload)` → `await hub.fetch(request)` |
| `ACCOUNT_SET_ADDRESS` | `client.subscribe({ kind: 'account', address })` |
| `ACCOUNT_GET_SUMMARY` | `await hub.fetch({ kind: 'account', address })` |
| `ACCOUNT_UPDATE` | arrives as a `FeedState` with `kind: 'account'` |

A window's Retry button maps to `client.retry(key)`.

Both `parse*` helpers return `{ ok: true, value } | { ok: false, rejection }`
where the rejection is `{ error: 'INVALID_REQUEST', detail }` — return it to the
renderer rather than throwing.

## Feeds vs one-shots

`FeedKey` is what a window *subscribes* to; `MarketFetchRequest` is what it wants
*once*. They are separate unions on purpose — a candle backfill is not something
to hold a refcount on.

```ts
type FeedKey =
  | { kind: 'snapshot';  symbol: Symbol }              // quote + funding + OI
  | { kind: 'orderbook'; symbol: Symbol }
  | { kind: 'candles';   symbol: Symbol; timeframe: Timeframe }
  | { kind: 'trades';    symbol: Symbol }
  | { kind: 'account';   address: string }
```

Every update is a `FeedState`: `{ id, key, kind, status, data, error, ts }` with
`status: 'loading' | 'live' | 'error'`. On error the last good `data` is kept, so
a window renders a stale value behind an error badge rather than blanking.

`subscribe` replays the current state to the new subscriber **synchronously**, so
a window has something to render on its first frame.

## What Hyperliquid actually provides

- **Funding history: yes.** `fundingHistory` returns realized hourly rates,
  capped at **500 rows per request** (~20 days). `getFundingHistory` is real.
- **Open-interest history: no.** There is no such endpoint. Only current OI, from
  the asset context. The Derivatives window ships OI as a **current value**, and
  `MarketFetchRequest` has deliberately no `open-interest-history` kind so it
  cannot be asked for by mistake.
- Funding is settled **hourly**, not 8-hourly. `FundingData.intervalHours` is 1;
  annualizing on the CEX convention would be an 8× error.
