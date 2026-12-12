# FinSpace

**An agent-native financial workspace for crypto traders.**

FinSpace is an Electron desktop terminal where you do not arrange the desk —
you say what you are trading and an agent builds it. The agent does not
describe what to look at; it creates, configures, moves and rebinds real
financial windows while it talks.

> *"I'm trading BTC perps, build me a useful workspace."* → a chart, market
> stats, an order book and a funding panel appear, laid out and bound to BTC.
> *"Now compare ETH."* → the desk splits. *"Switch everything to SOL except the
> BTC chart."* → it does exactly that.

Read-only by design: no orders, no signing, no keys. Trading *intelligence*,
not trading.

---

## Status

**v0.1.0 — pre-release.** The full stack works end to end against live
Hyperliquid data: workspace protocol, provider layer, six financial window
types, a command palette and hotkeys, and the agent loop. The test suite is
green, all typechecks are clean and the production build succeeds. Known
defects and open design questions are listed in
[`docs/KNOWN-ISSUES.md`](docs/KNOWN-ISSUES.md).

---

## Quickstart

**Prerequisites**

- **Node 24+** and npm 11+
- **A logged-in [Claude Code](https://claude.com/claude-code) CLI.** The agent
  runs on your Claude Code subscription via `@anthropic-ai/claude-agent-sdk`.
  FinSpace stores no API key and has nowhere to put one — see
  [Security model](#security-model).
- Windows, macOS or Linux for development. Only the Windows package target is
  wired (`npm run dist:win`).

```bash
git clone https://github.com/JanGerco/finspace.git
cd finspace
npm install
npm run dev
```

`npm run dev` comes up against **live Hyperliquid**, same as a packaged build,
so a dev run needs a network and is subject to the venue's rate limits; with no
network you get per-window feed errors rather than a populated desk.

For a desk that comes up fully populated with no network — on a plane, on flaky
wifi, for a deterministic screenshot — use the synthetic venue:

```bash
npm run dev:fixture
```

The market IPC path is identical either way, so "works on fixtures" is real
evidence about the live path rather than a parallel universe.

**Choosing a data source**

| `FINSPACE_DATA` | Result |
|---|---|
| unset | `live` — in development and in a packaged build alike |
| `live` | Hyperliquid, public endpoints only |
| `fixture` | the synthetic venue in `src/main/providers/fixture/` |

An explicit `FINSPACE_DATA` always wins. `npm run dev:fixture` is just
`FINSPACE_DATA=fixture npm run dev` spelled portably. In PowerShell:

```powershell
$env:FINSPACE_DATA='fixture'; npm run dev
```

Whichever source is active is shown in two places: an amber `fixture data`
badge in the status bar, and an amber `sim` stamp in the header of **every**
window. A trader must never be shown invented numbers without being told they
are invented.

`FINSPACE_USERDATA` overrides the userData directory, which is useful for
running a throwaway profile.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | electron-vite dev server with HMR, on **live** Hyperliquid |
| `npm run dev:fixture` | the same, on the synthetic venue — no network needed |
| `npm run build` | production build (catches things `dev` will not) |
| `npm run preview` | run the production build locally |
| `npm run check` | **typecheck + tests — the gate before anything is "done"** |
| `npm run typecheck` | all tsconfigs, `--noEmit` |
| `npm test` / `npm run test:watch` | vitest |
| `npm run fixtures:capture` | re-record fixtures from live Hyperliquid |
| `npm run e2e:live` | end-to-end run of the real app against live data (needs Claude Code) |
| `npm run dist:win` | packaged Windows build via electron-builder |

## How it works

Electron is load-bearing here, not incidental. Putting the data layer and the
LLM loop in **main** turns two hard requirements from discipline into
structure: windows *cannot* reach the network, and the renderer *cannot* hold a
credential.

```
main process                                     renderer
├─ Hyperliquid client  ─┐                        ├─ Zustand workspace store
├─ subscription registry┼─ ONE ws/poll    IPC    ├─ react-grid-layout
│    keyed (symbol,     │  per key        ◄────► ├─ financial windows
│    kind, timeframe)   │                        │    (subscribe by key)
├─ agent loop           │                        ├─ command palette + hotkeys
│    Claude Agent SDK ──┘                        └─ agent panel
│    tools = in-process MCP server                    (streamed narration)
└─ workspace persistence (userData JSON)
                        ▲
              src/shared/workspace/reducer.ts
              imported by BOTH main and renderer
```

**One action layer.** A human dragging a window, a typed command and the agent
calling `move_window` all go through the same pure reducer in
`src/shared/workspace/`. The renderer store and the agent loop delegate to it
and hold no layout logic of their own. There is no second layout system, and
the module graph enforces that rather than convention.

**Manual parity.** The agent is the primary control surface, not the only one.
The desk bar switches the whole workspace to another market, tiles the desk
into any of six layouts, and adds any window type; a window header pins that
window to its own market — or releases it back to following the desk — and
sets a chart's interval. Each of those is the same reducer call the matching
tool makes, so a hand-built desk and an agent-built one are the same object.

**The desk is a tiling, not a pile.** Every layout template covers the twelve
columns and the twenty viewport rows exactly — no hole, no margin, nothing
below the fold — whenever the windows' own minimum sizes allow it, and says so
when they cannot. Drag the wall between two windows and both sides move: what
one gives up the other takes. Pick a window up by its header and drop it on the
middle of another to trade places, or on an edge to stand it beside.

**zod-first.** The workspace types are `z.infer` of the same schemas the
agent's tool definitions are generated from, so the model's contract and the
reducer's validation cannot drift apart.

**The LLM makes semantic decisions, not geometry.** It says *what* window,
bound to *what* market; deterministic code decides where it lands.

Full detail: **[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)**.

### The vocabulary

Six window types — a closed union, so the agent cannot invent one:

`chart` · `market-stats` · `positions` · `orderbook` · `derivatives` · `trades`

Fourteen tools, every one of them a call into the reducer or a read of state:

`get_workspace_state` · `list_symbols` · `create_window` · `remove_window` ·
`configure_window` · `move_window` · `resize_window` · `set_workspace_context` ·
`set_window_context_binding` · `compare_symbol` · `rename_workspace` ·
`arrange_workspace` · `tile_workspace` · `resize_seam`

Markets are whatever Hyperliquid lists as perps, fetched at startup;
timeframes are `1m` through `1d`. See `src/shared/primitives.ts` and
[`docs/design/symbol-universe.md`](docs/design/symbol-universe.md).

## Repo layout

```
src/
├─ shared/          contracts imported by everything
│  ├─ primitives.ts     symbols, timeframes, venues, Millis
│  ├─ ipc-channels.ts   every channel name, in one place
│  └─ workspace/        schemas · reducer · tools · commands · layout · persistence
├─ main/
│  ├─ providers/        normalized models, Hyperliquid, fixtures, refcounted registry
│  ├─ agent/            the tool loop, tool definitions, system prompt
│  ├─ ipc/              handlers bridging the two processes
│  └─ services/         settings, workspace store, logger, local telemetry
├─ preload/         the `window.api` surface — deliberately narrow
└─ renderer/
   ├─ stores/           workspace + market Zustand stores
   ├─ components/       workspace grid, windows, command palette, agent panel
   └─ index.css         the warm-dark design system
e2e/                end-to-end harness against the real app and live data
docs/
├─ ARCHITECTURE.md  how the pieces fit together
├─ KNOWN-ISSUES.md  what is broken, and what was chosen
└─ design/          design notes
```

## Security model

FinSpace is read-only and holds no secret. This is enforced by tests, not by
good intentions — see [`SECURITY.md`](SECURITY.md).

- **No credential, anywhere.** The agent runs on your Claude Code
  subscription. There is no key channel, no key method on the renderer API,
  and no `safeStorage` import in `src`. A test asserts each of those.
- **The agent has no built-in tools.** The loop passes `tools: []`, so Bash,
  Read, Write and WebFetch are *absent from the model's context*, not merely
  denied. Only the workspace tools exist.
- **No trading.** No order placement, no signing, no wallet, no private keys,
  and no UI that implies otherwise. Addresses are read-only.
- **Windows never touch the network.** They subscribe to a refcounted key over
  IPC; main dedupes to one upstream connection per key.

## Documentation

| Document | What it is for |
|---|---|
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Module map, data flow, an agent turn end to end |
| [`docs/KNOWN-ISSUES.md`](docs/KNOWN-ISSUES.md) | What is broken, and what was chosen |
| [`docs/design/symbol-universe.md`](docs/design/symbol-universe.md) | How the set of tradable markets is discovered and validated |
| [`src/main/providers/README.md`](src/main/providers/README.md) | Provider contract, and what Hyperliquid really offers |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Workflow, conventions, how to verify |
| [`SECURITY.md`](SECURITY.md) | The security model and the tests that hold it |

## Explicitly not in scope

Trade execution, wallet signing, private keys, venue API keys, automated
trading, backtesting, tax, portfolio accounting, on-chain analytics, indicator
libraries, agent-written JavaScript.

## Support FinSpace

FinSpace is open source under the Apache-2.0 licence, and everything in it is
available to everyone, free of charge. You bring your own Claude Code
subscription.

If FinSpace is useful to you or your team, you can support its development.
Companies that want to fund a feature or an integration, or that need
professional support, can get in touch through
[GitHub Discussions](https://github.com/JanGerco/finspace/discussions).

Supporting FinSpace is optional.

## License

FinSpace is open source under the [Apache License, Version 2.0](LICENSE)
(SPDX `Apache-2.0`). Copyright © 2026 JanGerco. See [NOTICE](NOTICE).

You can use, change and ship it, also in commercial products, and you don't
have to publish your changes. When you share it, changed or not, follow
section 4 of the Apache License: include the licence and the NOTICE file, and
mark the files you changed.

The IBM Plex fonts in `resources/fonts/` keep their own licence, the
[SIL Open Font License 1.1](resources/fonts/OFL.txt).
