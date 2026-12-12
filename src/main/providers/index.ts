// Public surface of the provider layer. The IPC handlers should import
// from here and from `@shared/models/*` — never from `hyperliquid/`, which is
// an implementation detail behind `MarketDataProvider` / `AccountProvider`.

export type {
  AccountProvider,
  MarketDataProvider,
  ProviderErrorKind,
} from './types'
export { ProviderError } from './types'

export {
  SubscriptionRegistry,
  type FeedSink,
  type FeedTransport,
  type RegistryOptions,
  type Teardown,
} from './registry'

export {
  createProviderHub,
  createProviderTransport,
  mergeCandle,
  type FeedClient,
  type MarketFetchResult,
  type ProviderHub,
  type ProviderHubOptions,
} from './service'

export {
  parseFeedKey,
  parseMarketFetchRequest,
  type MarketFetchRequest,
  type Parsed,
  type RequestRejection,
} from './requests'

export {
  createHubForSource,
  resolveDataSource,
  type DataSource,
} from './source'

export {
  FixtureAccountProvider,
  FixtureMarketDataProvider,
  createFixtureProviders,
} from './fixture'

export { HyperliquidMarketDataProvider } from './hyperliquid/marketData'
export { HyperliquidAccountProvider } from './hyperliquid/account'
export { HYPERLIQUID_REST_URL, HYPERLIQUID_WS_URL } from './hyperliquid/client'
