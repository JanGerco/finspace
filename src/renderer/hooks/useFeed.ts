// `useFeed` — the only way a window gets data.
//
// A window declares the key it wants; the hook holds a ref for exactly as long
// as the window is mounted and re-renders it when that key's state changes. A
// window that changes symbol releases the old key and takes the new one in one
// effect, so switching the workspace to SOL closes the BTC feed the moment
// nothing is watching it.

import { useEffect, useMemo } from 'react'
import type { Symbol, Timeframe } from '@shared/primitives'
import { feedKeyId, type FeedKey, type FeedKind, type FeedState } from '@shared/models/feed'
import { acquireFeed, releaseFeed, useMarketStore } from '@/stores/marketStore'

/**
 * Subscribe for the lifetime of the component.
 *
 * Pass null to hold nothing — that is the honest shape for a positions window
 * with no account address, and it means the caller never has to fake a key just
 * to satisfy the rules of hooks.
 */
export function useFeed<K extends FeedKind>(
  key: (FeedKey & { kind: K }) | null,
): FeedState<K> | null {
  const id = key === null ? null : feedKeyId(key)

  // Depend on the ID, not the object: a window re-rendering for an unrelated
  // reason rebuilds its key literal, and an object-identity dependency would
  // unsubscribe and resubscribe on every one of those renders.
  useEffect(() => {
    if (key === null) return
    acquireFeed(key)
    return () => releaseFeed(key)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const state = useMarketStore((s) => (id === null ? undefined : s.feeds[id]))
  return (state as FeedState<K> | undefined) ?? null
}

export function useSnapshotFeed(symbol: Symbol): FeedState<'snapshot'> | null {
  return useFeed(useMemo(() => ({ kind: 'snapshot' as const, symbol }), [symbol]))
}

export function useOrderBookFeed(symbol: Symbol): FeedState<'orderbook'> | null {
  return useFeed(useMemo(() => ({ kind: 'orderbook' as const, symbol }), [symbol]))
}

export function useCandleFeed(symbol: Symbol, timeframe: Timeframe): FeedState<'candles'> | null {
  return useFeed(
    useMemo(() => ({ kind: 'candles' as const, symbol, timeframe }), [symbol, timeframe]),
  )
}

/** Null address means no account has been added — a real state, not a
 *  missing value, so the hook models it rather than the caller. */
export function useTradeFeed(symbol: Symbol): FeedState<'trades'> | null {
  return useFeed(useMemo(() => ({ kind: 'trades' as const, symbol }), [symbol]))
}

export function useAccountFeed(address: string | null | undefined): FeedState<'account'> | null {
  return useFeed(
    useMemo(
      () => (address == null || address === '' ? null : { kind: 'account' as const, address }),
      [address],
    ),
  )
}
