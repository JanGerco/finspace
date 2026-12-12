// HyperliquidAccountProvider — read-only account lookup by public address.
//
// There is no key, no signature and no order path in this file, and there is
// deliberately no seam where one could be added: the only input is an address
// string, and the only request type is `clearinghouseState`.

import type { Millis } from '@shared/primitives'
import { isValidAddress, normalizeAddress, type AccountState, type AccountSummary, type Position } from '@shared/models/account'
import { ProviderError, type AccountProvider } from '../types'
import { HyperliquidRestClient, type RestClientOptions } from './client'
import { clearinghouseStateSchema } from './schemas'
import { HYPERLIQUID_VENUE, normalizeAccountState } from './normalizers'

export interface HyperliquidAccountOptions {
  rest?: HyperliquidRestClient | RestClientOptions
  now?: () => Millis
}

export class HyperliquidAccountProvider implements AccountProvider {
  readonly venue = HYPERLIQUID_VENUE

  private readonly rest: HyperliquidRestClient
  private readonly now: () => Millis

  constructor(options: HyperliquidAccountOptions = {}) {
    this.rest =
      options.rest instanceof HyperliquidRestClient
        ? options.rest
        : new HyperliquidRestClient(options.rest)
    this.now = options.now ?? (() => Date.now())
  }

  /** Summary and positions in one call.
   *
   *  Hyperliquid answers an unknown or never-funded address with a zeroed state
   *  rather than an error, so "no such account" is indistinguishable from "empty
   *  account" upstream — which is why the address is validated here instead. */
  async getAccountState(address: string): Promise<AccountState> {
    if (!isValidAddress(address)) {
      throw new ProviderError('data', `not a valid wallet address: "${address}"`)
    }
    const user = normalizeAddress(address)
    const raw = await this.rest.info(
      { type: 'clearinghouseState', user },
      clearinghouseStateSchema,
      `account state for ${user}`,
    )
    return normalizeAccountState(user, raw, this.now())
  }

  async getAccountSummary(address: string): Promise<AccountSummary> {
    return (await this.getAccountState(address)).summary
  }

  async getPositions(address: string): Promise<Position[]> {
    return (await this.getAccountState(address)).positions
  }
}
