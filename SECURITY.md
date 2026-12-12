# Security model

FinSpace is a **read-only** trading terminal that **holds no secret**. Both of
those are enforced by tests rather than by good intentions, because both are the
kind of property that quietly erodes one convenience at a time.

---

## 1. There is no credential, anywhere

The agent runs on the user's **Claude Code subscription**, through
`@anthropic-ai/claude-agent-sdk`. FinSpace never sees an API key, so there is
nothing to store, encrypt, leak or accidentally log.

`src/main/services/settings.test.ts` asserts this at the source level:

| Test | What it forbids |
|---|---|
| *exposes no key channel at all* | no IPC channel name matching `key`/`secret`/`token` |
| *declares no key method on the renderer API surface* | nothing key-shaped on `window.api` |
| *never reaches for the OS keystore anywhere in the app* | **no `safeStorage` import in any `.ts`/`.tsx` under `src/`** |
| *keeps the settings blob free of anything sensitive* | settings.json holds dull, hand-editable state and nothing else |

Settings are deliberately plaintext a human can read and edit. That is safe
precisely *because* nothing sensitive is allowed in there — and the test is what
keeps it that way.

Venue access is public-endpoint only. Hyperliquid market data needs no key, and
an account address is a **public identifier** entered read-only.

> Earlier drafts of the design stored an Anthropic key in `safeStorage`. That
> is gone, and its absence is now an invariant. If you find yourself adding a
> secret, stop — the test will fail, and it is right.

## 2. The agent has no built-in tools

`src/main/agent/loop.ts` passes `tools: []` to the SDK, removing every built-in
Claude Code tool. Bash, Read, Write, Edit and WebFetch are **absent from the
model's context**, not merely denied — an important distinction, since a denied
tool is one prompt away from being allowed, while an absent one cannot be
called at all.

The model's entire capability surface is fourteen workspace tools, served by
an in-process MCP server whose handlers call the shared reducer or read state:

`get_workspace_state` · `list_symbols` · `create_window` · `remove_window` ·
`configure_window` · `move_window` · `resize_window` · `set_workspace_context` ·
`set_window_context_binding` · `compare_symbol` · `rename_workspace` ·
`arrange_workspace` · `tile_workspace` · `resize_seam`

`src/main/agent/loop.test.ts` asserts both halves: that every built-in is gone,
and that the registered handler set is exactly the workspace surface and nothing
matching `read|write|bash|edit`.

`allowedTools` is a wildcard over the FinSpace server only. The app has no
interactive permission surface, so an unapproved call would hang rather than
prompt — pre-approving a closed, harmless tool set is the honest arrangement.

## 3. Nothing here can trade

No order placement, no signing, no wallet connection, no private keys, no venue
API keys, no automated trading — and no UI that implies any of them exist.
Addresses are entered for read-only portfolio display.

This is a product boundary, not just a missing feature. A workspace that an LLM
rearranges on instruction should not be one keystroke away from an order ticket.

## 4. Process isolation

The Electron window is created with `sandbox: true`, `contextIsolation: true`,
`nodeIntegration: false`. The renderer reaches main through one hand-typed
`window.api` surface in `src/preload/`, grouped `workspaces` / `market` /
`agent` — and nothing else.

**Windows never touch the network.** A window subscribes to a refcounted
`FeedKey` over IPC; main dedupes to a single upstream connection per key. The
renderer has no HTTP client and no WebSocket of its own, so this is structural
rather than a rule someone has to remember.

## 5. Data handling

- Workspaces persist as plain JSON under Electron's `userData`. They contain
  layout and symbols — nothing personal beyond an address the user typed.
- No remote telemetry, no analytics, no crash reporting, no outbound call
  other than the venue's public endpoints and the Agent SDK's own traffic.
  There is a **local** usage log (`src/main/services/telemetry.ts`): an
  append-only JSONL file under `userData` that never leaves the machine and,
  by construction, never records an address, prompt text, model output or
  market data.
- Agent error messages are surfaced to the UI and are safe to display.
- Recorded fixtures under `__fixtures__/` are public market data.

---

## Reporting a vulnerability

Please do **not** open a public issue for anything security-relevant. Use
GitHub's private vulnerability reporting instead: the **Security** tab of this
repository → **Report a vulnerability**.

If you find a way to make the app hold a secret, reach the network from a
window, or give the model a tool it should not have, that is exactly the class
of bug worth reporting — it means one of the invariants above has a hole in it.
