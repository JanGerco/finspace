// Positions — size, entry, mark, PnL, leverage, liquidation.
//
// The account feed is keyed by ADDRESS, not by symbol, so this window does not
// follow the workspace symbol the way the others do. `followsWorkspaceSymbol`
// narrows the rows it shows; it never changes what is subscribed, because the
// venue returns the whole book in one call either way and filtering upstream
// would mean a second subscription per symbol for no data we don't already have.

import type { JSX } from 'react'
import type { Symbol } from '@shared/primitives'
import type { Position } from '@shared/models/account'
import { useAccountFeed } from '@/hooks/useFeed'
import { useAccountStore } from '@/stores/accountStore'
import { formatPct, formatPrice, formatSignedUsd, formatSize, formatUsd, signClass } from '@/lib/format'
import { cn } from '@/lib/cn'
import { FeedFallback } from './FeedFallback'

export function PositionsBody({
  symbol,
  followsWorkspaceSymbol,
}: {
  symbol: Symbol
  followsWorkspaceSymbol: boolean
}): JSX.Element {
  // The account is app state, not desk state — one wallet, every desk.
  const address = useAccountStore((s) => s.address)
  const feed = useAccountFeed(address)

  // No address is not a failure — it is the state every new user starts in, and
  // it has a specific thing to say.
  if (address === null || address === '') {
    return (
      <div className="win-placeholder" data-testid="positions-no-account">
        <span className="t-hint">no account added</span>
        <span className="t-hint">paste a public address in the top bar</span>
      </div>
    )
  }

  const state = feed?.data ?? null
  if (state === null) return <FeedFallback feed={feed} what="positions" />

  const rows = followsWorkspaceSymbol
    ? state.positions.filter((p) => p.symbol === symbol)
    : state.positions
  const totalPnl = state.positions.reduce((sum, p) => sum + p.unrealizedPnl, 0)

  return (
    <div className="pos" data-testid="positions-body">
      <div className="pos-summary">
        <Summary label="Account value" value={formatUsd(state.summary.accountValue)} />
        <Summary
          label="Unrealized"
          value={formatSignedUsd(totalPnl)}
          tone={signClass(totalPnl)}
        />
        <Summary label="Margin used" value={formatUsd(state.summary.totalMarginUsed)} />
        <Summary label="Withdrawable" value={formatUsd(state.summary.withdrawable)} />
      </div>

      {rows.length === 0 ? (
        <p className="t-hint m-0 px-3 py-3">
          {followsWorkspaceSymbol ? `no open ${symbol} position` : 'no open positions'}
        </p>
      ) : (
        <table className="tbl">
          <thead>
            <tr className="t-label">
              <th className="text-left">Symbol</th>
              <th>Size</th>
              <th>Entry</th>
              <th>Mark</th>
              <th>PnL</th>
              <th>ROE</th>
              <th>Lev</th>
              <th>Liq</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((position) => (
              <Row key={`${position.venue}:${position.symbol}`} position={position} />
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

function Row({ position }: { position: Position }): JSX.Element {
  const tone = signClass(position.unrealizedPnl)
  return (
    <tr data-testid={`position-${position.symbol}`}>
      <td className="text-left">
        <span className="t-num">{position.symbol}</span>{' '}
        {/* Side is a colour AND a word: colour alone fails for the ~8% of
            traders with red-green deficiency, on the one column where being
            wrong is expensive. */}
        <span className={cn('t-hint', position.side === 'long' ? 'v-up' : 'v-down')}>
          {position.side === 'long' ? 'LONG' : 'SHORT'}
        </span>
        <span className="t-hint"> {position.marginMode === 'cross' ? 'X' : 'ISO'}</span>
      </td>
      <td className="t-num">{formatSize(position.size)}</td>
      <td className="t-num">{formatPrice(position.entryPrice)}</td>
      <td className="t-num">{formatPrice(position.markPrice)}</td>
      <td className={cn('t-num', tone)}>{formatSignedUsd(position.unrealizedPnl)}</td>
      <td className={cn('t-num', tone)}>{formatPct(position.returnOnEquity, 1)}</td>
      <td className="t-num">{position.leverage}×</td>
      {/* A cross position genuinely has no liquidation price of its own;
          rendering 0 would read as imminent liquidation. */}
      <td className="t-num text-[rgb(var(--fg-muted))]">
        {position.liquidationPrice === null ? '—' : formatPrice(position.liquidationPrice)}
      </td>
    </tr>
  )
}

function Summary({
  label,
  value,
  tone,
}: {
  label: string
  value: string
  tone?: '' | 'v-up' | 'v-down'
}): JSX.Element {
  return (
    <div className="stat-cell">
      <span className="t-label">{label}</span>
      <span className={cn('t-num', tone)}>{value}</span>
    </div>
  )
}
