// One switch, from window type to window.
//
// This file resolves nothing and fetches nothing. It hands each body the
// RESOLVED context — the symbol and timeframe the window is actually
// showing after binding — and the body subscribes to that. So "switch
// everything to SOL except the BTC chart" is not a case anything here handles:
// the resolved symbol changes, the key changes, and `useFeed` swaps the
// subscription. That is the whole mechanism.

import type { JSX } from 'react'
import { isKnownUnlisted } from '@shared/symbol-universe'
import type { FinancialWindow, ResolvedWindowContext } from '@shared/workspace'
import { useMarketStore } from '@/stores/marketStore'
import { ChartBody } from './ChartBody'
import { DerivativesBody } from './DerivativesBody'
import { MarketStatsBody } from './MarketStatsBody'
import { OrderBookBody } from './OrderBookBody'
import { PositionsBody } from './PositionsBody'
import { TradesBody } from './TradesBody'

interface WindowBodyProps {
  window: FinancialWindow
  resolved: ResolvedWindowContext
}

export function WindowBody({ window, resolved }: WindowBodyProps): JSX.Element {
  // Subscribed rather than read once: the universe arrives after the first
  // paint, and a window that resolved before it landed has to repaint when it
  // does. `isKnownUnlisted` is the value; this is the notification.
  useMarketStore((st) => st.universe)

  // A market the venue has stopped listing. `positions` is exempt because its
  // body is the whole account book rather than one market — it has a symbol
  // resolved for it, but it does not draw one.
  if (window.type !== 'positions' && isKnownUnlisted(resolved.symbol)) {
    return <UnlistedMarket symbol={resolved.symbol} />
  }

  switch (window.type) {
    case 'chart':
      return <ChartBody symbol={resolved.symbol} timeframe={resolved.timeframe} />

    case 'market-stats':
      return <MarketStatsBody symbol={resolved.symbol} />

    case 'orderbook':
      return <OrderBookBody symbol={resolved.symbol} depth={window.config.depth} />

    case 'derivatives':
      return <DerivativesBody symbol={resolved.symbol} mode={window.config.mode} />

    case 'positions':
      return (
        <PositionsBody
          symbol={resolved.symbol}
          followsWorkspaceSymbol={window.config.followsWorkspaceSymbol}
        />
      )

    case 'trades':
      return <TradesBody symbol={resolved.symbol} limit={window.config.limit} />
  }
}

/**
 * What a window shows when the market under it is gone.
 *
 * A desk saved on a market the venue has since delisted LOADS —
 * `deserializeWorkspace` validates the shape of a symbol and not its listing,
 * so nothing about the desk is dropped or rewritten (see
 * `docs/design/symbol-universe.md`, section 4). This is the other half of that
 * decision: the window keeps its place, its size and its binding, and says
 * plainly why it is empty.
 *
 * It is drawn INSTEAD of subscribing. The feed would open, the provider would
 * throw `not-found`, and the window would show the venue's own wording for it
 * — which is true but reads as a transient failure with a Retry beside it,
 * when the honest answer is that retrying cannot help.
 *
 * Only ever drawn on a confident "no": `isKnownUnlisted` is false while the
 * universe has not loaded, so a venue we cannot reach leaves every window on
 * its ordinary error path.
 */
function UnlistedMarket({ symbol }: { symbol: string }): JSX.Element {
  return (
    <div className="win-placeholder" data-testid="unlisted-market" data-symbol={symbol}>
      <span className="t-hint text-[rgb(var(--warn))]">{symbol} is no longer listed</span>
      <span className="t-hint">the venue has stopped carrying this market</span>
    </div>
  )
}
