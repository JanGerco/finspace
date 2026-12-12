// Choosing the public address definition-of-done step 3 is proved against.
//
// Step 3 is "see their positions". An address with no open position proves
// nothing — the window renders its empty state and the run reports green on a
// feature nobody exercised. So the address has to be checked, not assumed.
//
// Precedence:
//   1. FINSPACE_E2E_ADDRESS, if you supplied one.
//   2. DEFAULT_ADDRESS below — picked from the public Hyperliquid leaderboard
//      on 2026-08-24 because it held BTC, ETH and SOL at once, long and short,
//      in a set small enough to print.
//   3. If (2) has since flattened, scan the leaderboard again and take the
//      first address that currently holds something, saying loudly that it did.
//
// This is public read-only data: an address is an identifier, not a credential.
// Nothing here asks for, accepts or could use a key, a seed or a signature.

import type { AccountState } from '../src/shared/models/account'

/** Held BTC +7.04, ETH −92.44, SOL −420.07, XRP and HYPE when it was chosen. */
export const DEFAULT_ADDRESS = '0x7b7f72a28fe109fa703eeed7984f2a8a68fedee2'

/** The public leaderboard. Not part of the app — only this harness reads it,
 *  and only when the pinned address has gone flat. */
const LEADERBOARD_URL = 'https://stats-data.hyperliquid.xyz/Mainnet/leaderboard'

export type AddressOrigin = 'supplied' | 'pinned' | 'discovered'

export interface ChosenAddress {
  address: string
  origin: AddressOrigin
  state: AccountState
}

/** Reads account state through whatever the caller passes — in the run that is
 *  the real ACCOUNT_GET_SUMMARY handler, so discovery travels the same path the
 *  app does rather than a private shortcut. */
export type ReadAccount = (address: string) => Promise<AccountState | null>

export async function chooseAddress(read: ReadAccount): Promise<ChosenAddress> {
  const supplied = process.env.FINSPACE_E2E_ADDRESS?.trim()
  if (supplied) {
    const state = await read(supplied)
    if (state === null) throw new Error(`FINSPACE_E2E_ADDRESS was rejected: ${supplied}`)
    return { address: supplied, origin: 'supplied', state }
  }

  const pinned = await read(DEFAULT_ADDRESS)
  if (pinned !== null && pinned.positions.length > 0) {
    return { address: DEFAULT_ADDRESS, origin: 'pinned', state: pinned }
  }

  const found = await discover(read)
  if (found === null) {
    throw new Error(
      'no public address with open positions found — pass FINSPACE_E2E_ADDRESS=0x…',
    )
  }
  return found
}

async function discover(read: ReadAccount): Promise<ChosenAddress | null> {
  const response = await fetch(LEADERBOARD_URL)
  if (!response.ok) return null
  const body = (await response.json()) as { leaderboardRows?: { ethAddress?: unknown }[] }
  const rows = body.leaderboardRows ?? []

  // Twenty is a bound on the run, not a sample size: the point is to find one
  // usable address quickly, and the leaderboard is sorted by account value, so
  // the first rows are the ones most likely to be carrying risk.
  for (const row of rows.slice(0, 20)) {
    const address = typeof row.ethAddress === 'string' ? row.ethAddress : null
    if (address === null) continue
    const state = await read(address)
    if (state !== null && state.positions.length > 0) {
      return { address, origin: 'discovered', state }
    }
  }
  return null
}
