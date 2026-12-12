// Which venue the app is talking to — decided once, here.
//
// FinSpace can run against Hyperliquid or against the synthetic venue in
// `fixture/`. That choice is made in exactly one place and then reported to the
// renderer, because the failure mode this guards against is showing a trader
// invented numbers without saying so. The status bar and the per-window `SIM`
// stamp both render whatever `MARKET_SOURCE` returns; nothing else in the app is
// allowed to decide, and nothing may branch on it for any other purpose.

import { createProviderHub, type ProviderHub } from './service'
import { createFixtureProviders } from './fixture'

export type DataSource = 'live' | 'fixture'

/**
 * `FINSPACE_DATA=live|fixture` wins when set, in both directions.
 *
 * Otherwise **live** — in a dev run exactly as in a packaged build. This
 * reverses the original default, and the reason is the complaint that produced
 * it: "whenever I open a view it seems fabricated." It was. The first fix was
 * disclosure (the amber `SIM` stamp now in every window header, because a badge
 * in a 22px status bar is not disclosure), but disclosure was only half of it.
 * A developer opening FinSpace is looking at a market, and the honest thing to
 * put in front of them is the market. Dev and packaged agreeing also means the
 * run you develop against is the run you ship, which is one fewer place for a
 * live-only bug to hide until release.
 *
 * The argument for the old default has *not* stopped being true, and this is
 * where it now lives: a dev run should be able to come up as a full desk on a
 * plane with no network, and — more importantly — the market IPC path is
 * exercised identically either way, so "works on fixtures" is real evidence
 * about the live path rather than a parallel universe. Both of those are still
 * worth having, which is why `FINSPACE_DATA=fixture` (or `npm run dev:fixture`)
 * stays a first-class, documented path rather than being demoted to a debugging
 * flag. The synthetic venue did not lose its job; it lost only the privilege of
 * being what you get when you did not ask.
 *
 * Rejected: keeping fixture in dev and making the stamp louder still. The stamp
 * is already as loud as a window header gets; what it revealed was not that the
 * fabrication was hidden, but that it was there at all when nobody asked for
 * it. Note also that the dev/packaged branch is *gone*, not inverted — with
 * both answers the same there is nothing left for `NODE_ENV` or
 * `ELECTRON_RENDERER_URL` to decide here, and a branch whose arms agree is a
 * lie about where the decision is made.
 */
export function resolveDataSource(env: NodeJS.ProcessEnv = process.env): DataSource {
  const explicit = env.FINSPACE_DATA?.trim().toLowerCase()
  if (explicit === 'live' || explicit === 'fixture') return explicit
  return 'live'
}

/** The hub for a source. `live` takes the hub's own defaults (Hyperliquid);
 *  `fixture` injects the synthetic providers and everything above is unchanged. */
export function createHubForSource(source: DataSource): ProviderHub {
  return source === 'fixture' ? createProviderHub(createFixtureProviders()) : createProviderHub()
}
