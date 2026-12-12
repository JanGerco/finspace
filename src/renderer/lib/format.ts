// Number formatting for the windows.
//
// Two rules, both about density and both easy to get wrong:
//
//   * Decimals follow the MAGNITUDE, not the field. A price column holding
//     112,431.4 and 0.0412 with the same two decimals is unreadable at one end
//     and lying at the other.
//   * Anything a trader compares down a column is padded to a fixed width by
//     the tabular-figure font (.t-num), so formatting here never adds spaces.
//
// Every function tolerates null/undefined and non-finite input, because a feed
// that has not arrived is the normal first frame of every window.

const EM_DASH = '—'

function isNum(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** Decimals for a price, by size. 112431.4 / 4182.55 / 205.412 / 0.04127. */
export function priceDecimals(value: number): number {
  const abs = Math.abs(value)
  if (abs >= 10_000) return 1
  if (abs >= 1_000) return 2
  if (abs >= 1) return 3
  if (abs >= 0.01) return 5
  return 8
}

export function formatPrice(value: number | null | undefined): string {
  if (!isNum(value)) return EM_DASH
  return value.toLocaleString('en-US', {
    minimumFractionDigits: priceDecimals(value),
    maximumFractionDigits: priceDecimals(value),
  })
}

/** Compact USD: $1.94B, $312.4M, $84.2K, $912. Used wherever a number is read
 *  for its order of magnitude rather than its exact value. */
export function formatUsdCompact(value: number | null | undefined): string {
  if (!isNum(value)) return EM_DASH
  const sign = value < 0 ? '-' : ''
  const abs = Math.abs(value)
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}M`
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`
  return `${sign}$${abs.toFixed(0)}`
}

/** Exact USD with cents — account value, margin, anything that is a balance. */
export function formatUsd(value: number | null | undefined): string {
  if (!isNum(value)) return EM_DASH
  const sign = value < 0 ? '-' : ''
  return `${sign}$${Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}

/** Signed USD, for PnL. The sign is always shown: a positive number without a
 *  `+` beside a negative one reads as a different kind of value. */
export function formatSignedUsd(value: number | null | undefined): string {
  if (!isNum(value)) return EM_DASH
  return `${value >= 0 ? '+' : '-'}$${Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}

/** Fractional input, percent output: 0.0123 → "+1.23%". */
export function formatPct(
  value: number | null | undefined,
  decimals = 2,
  signed = true,
): string {
  if (!isNum(value)) return EM_DASH
  const pct = value * 100
  const sign = signed && pct >= 0 ? '+' : ''
  return `${sign}${pct.toFixed(decimals)}%`
}

/** Base-unit size. Three decimals is enough for 0.001 BTC and not so many that
 *  a SOL size becomes a wall of zeros. */
export function formatSize(value: number | null | undefined): string {
  if (!isNum(value)) return EM_DASH
  const abs = Math.abs(value)
  const decimals = abs >= 1_000 ? 0 : abs >= 1 ? 3 : 4
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })
}

/** Whole units with separators — open interest in base terms, order counts. */
export function formatCount(value: number | null | undefined): string {
  if (!isNum(value)) return EM_DASH
  return Math.round(value).toLocaleString('en-US')
}

/** Sign class for the financial pair. Returns '' at exactly zero so an
 *  unchanged value is neutral rather than arbitrarily green. */
export function signClass(value: number | null | undefined): '' | 'v-up' | 'v-down' {
  if (!isNum(value) || value === 0) return ''
  return value > 0 ? 'v-up' : 'v-down'
}

export { EM_DASH }
