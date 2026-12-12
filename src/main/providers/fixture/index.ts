// Public surface of the fixture venue. Callers pick it through
// `resolveDataSource` in ../source.ts; nothing above the provider layer should
// import this file directly, or "am I looking at real data" becomes a question
// answered in several places.

export {
  FixtureAccountProvider,
  FixtureMarketDataProvider,
  createFixtureProviders,
  type FixtureOptions,
} from './provider'

export {
  candleAt,
  candleSeries,
  fundingRateAt,
  openInterestAt,
  priceAt,
  type FixtureCandle,
} from './series'
