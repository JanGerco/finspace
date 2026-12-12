# Architecture

How the pieces fit together, and why they are where they are.

This file is the map: what each module owns, what crosses which boundary, and
what one agent turn actually does. Open defects and design questions are in
[`docs/KNOWN-ISSUES.md`](KNOWN-ISSUES.md).

---

## The shape of it

Three source trees, one contract between them.

```
src/shared/     pure TypeScript. No electron, no react, no venue.
                Loaded by BOTH processes. This is the contract.
src/main/       node. Network, LLM, disk. Nothing renders here.
src/preload/    the narrow bridge. Context-isolated.
src/renderer/   react. Draws things. Cannot reach the network.
```

The split is not cosmetic. Two requirements that would otherwise be discipline
become structure:

- **Windows cannot make network calls** — they have no client to call with.
  They subscribe to a *key* over IPC, and main owns the one connection per key.
- **The renderer cannot hold a credential** — there is nothing to hold. The
  agent loop lives in main and runs on the user's Claude Code subscription.

---

## `src/shared` — the contract

### `primitives.ts`

The tiny vocabulary every layer agrees on: `SYMBOLS` (BTC/ETH/SOL),
`TIMEFRAMES` (1m…1d), `VENUES`, `Side`, `Millis`, `IsoDate`. Nothing in here
may import from `main` or `renderer`.

`Millis` is the rule that stops timestamp bugs: every timestamp crossing a layer
boundary is milliseconds since epoch — never a `Date`, never seconds, never a
string. Providers normalize *into* it.

A second definition of `Timeframe` anywhere in the repo is a bug. One competing
IPC contract already had to be unwound.

### `ipc-channels.ts`

Every channel name, in one object, namespaced `domain:verb`. A rename becomes a
compile error rather than a silent no-op. Grouped: system, workspace
persistence, market data, account, agent.

### `workspace/` — the protocol

The heart of the app, and the only place layout logic exists.

| Module | Owns |
|---|---|
| `schemas.ts` | zod schemas for windows, configs, context, the serialized workspace. `FINANCIAL_WINDOW_TYPES` is a closed union — the agent cannot invent a window type. |
| `types.ts` | `z.infer` of the above, plus `MAX_WINDOWS`, `MIN_WINDOW_SIZE`, labels |
| `reducer.ts` | every mutation: create / remove / configure / move / resize / context / rename / arrange, and `applyToolCall` over all of them |
| `layout.ts` | deterministic geometry: `findSlot`, `resolveOverlaps`, `generateLayout`, `enforceMinimumSize` |
| `context.ts` | workspace context vs per-window binding, pinning, `resolveWindowContext` |
| `agent-state.ts` | the trimmed view of the desk the model reads (`getAgentWorkspaceState`) |
| `tools.ts` | tool names, arg schemas, and JSON-Schema generation for the model |
| `errors.ts` | the structured error codes a rejected call returns |
| `persistence.ts` | serialize / deserialize / validate / summarize |

Import from `workspace/index.ts` and no deeper. Anything not re-exported there
is an implementation detail.

**zod-first, in one direction.** Schemas are written first; types are `z.infer`
of them; the agent's tool definitions are generated from the *same* schemas via
`toJsonSchema`. So the contract the model is given and the validation the
reducer performs are the same object. They cannot drift.

**The reducer is pure and total.** Every action returns a `ToolOutcome`:

```ts
{ workspace: Workspace, result: ToolResult }

type ToolResult =
  | { ok: true;  summary: string; windowIds: string[]; state?: AgentWorkspaceState }
  | { ok: false } & WorkspaceError    // { error: 'WINDOW_NOT_FOUND', windowId: '…' }
```

A rejected call returns the workspace **unmodified** — that is the contract, and
it is why an invalid tool call can never corrupt state. The failure goes back to
the model as structured data it can correct on the next step, not as an
exception.

`summary` is deliberately an account of *what happened*, which is not always
what was asked: a resize below the minimum reports the size actually applied, so
the agent tells the truth rather than echoing the request.

**Geometry is derived, never stored twice.** `commit()` re-packs the window list
on every mutating action, so the no-overlap invariant cannot be skipped by
adding an action and forgetting to call the packer. The grid the renderer draws
is computed from the workspace each render.

---

## `src/main` — data, model, disk

### `providers/` — one connection per key

Full contract in [`src/main/providers/README.md`](../src/main/providers/README.md).

```
ProviderHub
├─ live:    HyperliquidClient  (REST + WebSocket, public endpoints only)
└─ fixture: synthetic venue, replayed from recorded JSON
       ↓ normalizers (every Hyperliquid number arrives as a STRING)
   shared/models/*  — market, feed, account
       ↓
   subscription registry, refcounted by FeedKey
```

`FeedKey` is what a window *subscribes* to; `MarketFetchRequest` is what it
wants *once*. Separate unions on purpose — a candle backfill is not something to
hold a refcount on.

Every update is a `FeedState`: `{ id, key, kind, status, data, error, ts }` with
`status: 'loading' | 'live' | 'error'`. On error the last good `data` is kept, so
a window renders a stale value behind an error badge rather than blanking.
`subscribe` replays current state to a new subscriber **synchronously**, so a
window has something to draw on its first frame.

**Live vs fixture is decided once**, in `source.ts`, from `FINSPACE_DATA`, and
then *reported* to the renderer over `MARKET_SOURCE`. No window may branch on it
— otherwise the two stop being the same code path, and "works on fixtures"
stops being evidence.

The default is **live**, with no dev/packaged distinction: fixture data is
something you now only ever get by asking for it (`FINSPACE_DATA=fixture`, or
`npm run dev:fixture`). It used to be the dev default, and the reason it is not
any more is that a desk of invented numbers is the wrong thing to open when
nobody asked for one — disclosure, which the per-window `SIM` stamp does, was
only half the fix. The offline-dev argument for fixtures did not go away, so
that path stays first-class; it just is not the fall-through.

### `agent/` — the loop

`loop.ts` drives `query()` from `@anthropic-ai/claude-agent-sdk`:

- **Tools are an in-process MCP server** (`createSdkMcpServer`) whose handlers
  call `applyToolCall` in `src/shared/workspace/`. The model's contract cannot
  drift from what the reducer accepts, because both come from `TOOL_ARG_SCHEMAS`.
- **`tools: []`** removes every built-in Claude Code tool. Bash, Read, Write and
  WebFetch are *absent from the model's context*, not merely denied. A trading
  terminal has no business carrying them.
- **`allowedTools: ['mcp__finspace__*']`** — the app has no interactive
  permission surface, so an unapproved call would simply hang.
- **`includePartialMessages: true`** — narration streams token by token, so the
  panel fills in as the model writes.
- A tool failure is returned to the model as a *result*, never thrown.

`systemPrompt.ts` builds the prompt, varying on whether an account is connected.
This is where agent behaviour gets tuned — window reuse over duplication,
describing outcomes rather than narrating tool calls.

### `services/` and `ipc/`

`services/` holds settings (a deliberately dull JSON file — see
[`SECURITY.md`](../SECURITY.md)), the workspace store under `userData`, and the
logger. `ipc/` registers the handlers that bridge renderer requests to the two
subsystems above.

---

## `src/preload`

A single `window.api` object, hand-typed in `index.d.ts`, grouped
`workspaces` / `market` / `agent`. Deliberately narrow: the renderer can reach
exactly these calls and nothing else.

> **Trap:** `index.d.ts` is hand-written. A bare `tsc -p tsconfig.node.json`
> generates a declaration that overwrites it and breaks typing repo-wide. Always
> `--noEmit`.

---

## `src/renderer`

```
App.tsx                     two surfaces: home, and the desk. The rail spans both
├─ HomeView                 where a session starts
│  ├─ Composer              the same box the rail carries, at hero size
│  ├─ AddressForm           and the same field the top-bar popover carries
│  ├─ DeskCard              open · rename in place · delete · select
│  └─ DeskThumbnail         a saved desk drawn from its own layout, not a screenshot
├─ ContextPickers           top-bar symbol + timeframe, straight into the reducer
├─ DeskBar                  desk symbol switch · layout picker · add a window
│  └─ LayoutMenu            snap-layout flyout; thumbnails ARE `templateSlots`
└─ WorkspaceGrid            react-grid-layout v2 over the shared reducer
   ├─ SeamHandles           the walls between windows; drag moves BOTH sides
   ├─ WindowMove            header drag; swap · insert beside · move to free cells
   └─ WindowFrame           chrome, focus, context pickers
      ├─ ContextPickers     this window's symbol + timeframe, pin or follow
      └─ WindowBody         switch over the six window types
         ├─ ChartBody       lightweight-charts, sage/brick candles
         ├─ MarketStatsBody
         ├─ PositionsBody
         ├─ OrderBookBody
         ├─ DerivativesBody funding chart · OI as a current value only
         └─ AgentPanel      Transcript · action chips · Composer
```

Everything that changes the saved list — open, save, save-as-new, delete,
rename — lives in `useSavedWorkspaces` in `App.tsx` and is handed to both the
rail and the wall. Neither surface talks to `window.api.workspaces` itself, so
"what a delete means" is answered once: the saved copy goes, the desk on screen
does not.

Home is a view, not a route: `App.tsx` holds a `'home' | 'desk'` flag and the
top bar toggles it. There is no router, no history, and nothing about the
surface is persisted — coming back to home on the next launch is what makes it
a place to start rather than a screen you learn to click past. Home owns no
state the desk could disagree with: its composer is the rail's send path, its
asset buttons are the desk bar's store mutators, and its cards are the rail's
rows.

`components/ui/Menu.tsx` is the one dropdown all of those open. It portals out
of the window it belongs to — `.win` clips its overflow — and its trigger is a
real button, which is what keeps the grid from reading a click on it as a drag.

`stores/workspaceStore.ts` delegates every mutation to the shared reducer and
holds no layout logic. `stores/marketStore.ts` mirrors `FeedState` per key;
`hooks/useFeed.ts` is the subscribe/unsubscribe lifecycle a window body uses.

Drag and resize commit through `onDragStop` / `onResizeStop` — **not**
`onLayoutChange`, which also fires for programmatic updates and would echo every
agent action back as a second, redundant mutation.

The grid does not drag at all (`dragConfig.enabled: false`). A window is moved
by its header, and what the drop means is decided by where it lands: the MIDDLE
of another window swaps the two, an EDGE of one cuts that window in half and
stands the carried one in the half you aimed at, and free cells move it there.
Anything else — a half too small for what would go in it, a pair that cannot
trade slots — changes nothing, which RGL cannot express: once its internal
layout has moved, only a genuinely different `layout` prop resets it. All three
outcomes are drawn under the cursor before they happen, and `settlePosition`
draws the free-cell one where the window will come to REST, since the desk is
vertically compacted and an outline over a gap it would fall out of is a
promise the drop cannot keep.

Its resize handles are the two bottom CORNERS only. An edge is a
seam — a wall shared with the neighbour — and dragging one is a single
`resizeSeam` over every window on both sides, applied a step at a time while the
pointer moves. That cannot be an RGL resize: RGL resizes one item and then
compacts, which is exactly the hole a seam exists to avoid.

---

## One agent turn, end to end

```
1. Composer         → api.agent.send({ turnId, message, workspace })
                      The renderer's store is the authority while a human is
                      dragging, so the desk travels WITH the request. No second
                      copy drifts in main between turns.

2. main/agent/loop  → query({ systemPrompt, mcpServers, tools: [], … })

3. per token        → AGENT_EVENT { type: 'text', delta }      → transcript grows

4. per tool call    → applyToolCall(workspace, call)           → shared reducer
                      AGENT_EVENT { type: 'tool', summary, ok } → action chip
                      AGENT_EVENT { type: 'workspace', … }      → desk redraws

5. turn end         → AGENT_EVENT { type: 'done' }
                      AGENT_SEND resolves { ok, results[] }
```

Step 4 is emitted **after each tool call**, not once at the end. That is what
makes the desk rearrange *while* the agent is still talking — the single most
important thing about how the product feels.

Windows created this way subscribe to their feed keys on mount, exactly as
user-created ones do. There is no agent-specific data path.

---

## Invariants

Each has a test. If one is inconvenient, the answer is almost never to weaken
it.

1. **One action layer.** A human drag and an agent `move_window` both go
   through `applyToolCall` in `src/shared/workspace/`. The renderer store and
   the main-process agent loop both delegate to it and hold no workspace logic
   of their own. There must never be a second layout system.
2. **The app holds no secret.** The agent runs on the user's Claude Code
   subscription; there is no API key to store, and there must not be.
3. **The agent has no built-in tools.** `tools: []` keeps Bash, Read, Write and
   the rest out of the model's context entirely.
4. **A rejected tool call returns the workspace unchanged** and comes back to
   the model as a structured error it can correct. An invalid call never
   corrupts state.
5. **Windows never reach the network.** They subscribe to a refcounted key over
   IPC; main dedupes to one upstream connection per key.
6. **The LLM makes semantic decisions, not geometry.** Layout is computed by
   deterministic code from stated intent.
7. **Read-only.** No trading, signing, keys or order placement, and nothing
   that implies otherwise.
8. **The account is app state, not desk state.** A saved workspace describes a
   layout; it must never carry a wallet address, and the agent has no tool
   argument that sets one.

---

## Deliberate constraints

- **No native modules.** This keeps `electron-rebuild` out of the build
  entirely. Adding a native dependency is a decision, not a convenience.
- **zod is split on purpose.** `shared/workspace/**` uses `zod/v4` (required by
  the Agent SDK, and the path for new code); `main/providers/**` pins `zod/v3`,
  whose schemas run fine under v4 but do not *type* under it. Do not
  half-convert a file.
- **`lightweight-charts` is stubbed in tests.** happy-dom has no canvas 2D
  context; `vitest.config.ts` aliases it to a stub, or every surrounding
  component test goes down with it.
- **`@types/react-grid-layout` is not installed** — v2 ships its own typings,
  and v1 examples written from memory will not compile against it.
